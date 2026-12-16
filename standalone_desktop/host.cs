// Workbench-owned session-bound Windows adapter, derived from the existing
// HASHI desktop helper. No sockets, commands or credentials. The executable
// and its installed directory must be writable only by SYSTEM/Administrators.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace HashiDesktop {
  sealed class HostRefusedException : Exception {
    internal readonly string Code;
    internal readonly int Status;
    internal HostRefusedException(string code,int status) : base(code) { Code=code; Status=status; }
  }

  // What a `text` event turns into at the Windows input boundary.
  //
  // The draft box is an editor: its newlines are editable characters and must
  // travel as text. A keystroke is not available here - the explicit Enter
  // shortcut owns VK_RETURN, and on the login desktop the layout path would turn
  // a draft newline into Ctrl+VK_RETURN.
  //
  // The character a Windows text target inserts as a line break is CR (U+000D):
  // a multiline EDIT control inserts one break for it, and a console reads it as
  // the end of the line. LF (U+000A) is what the draft stores, but targets that
  // are not multiline simply drop it, so it is normalised to CR here.
  static class TextPlan {
    internal const char LineBreak='\r';
    internal const int Character=0, KeyPress=1;
    internal struct Unit {
      internal int Kind; internal char Value;
      internal Unit(int kind,char value) { Kind=kind; Value=value; }
    }
    internal static string Normalize(string text) { return text.Replace("\r\n","\n").Replace("\r","\n"); }
    internal static bool IsNewline(char c) { return c=='\r' || c=='\n'; }

    internal static List<Unit> Units(string text) {
      var units=new List<Unit>();
      foreach(char c in Normalize(text)) {
        if(c=='\t') units.Add(new Unit(KeyPress,'\t'));
        else if(c=='\n') units.Add(new Unit(Character,LineBreak));
        else units.Add(new Unit(Character,c));
      }
      return units;
    }

    // A draft newline is never resolved through the keyboard layout, so the
    // login desktop cannot press a real Enter for it.
    internal static bool MapsWithKeyboardLayout(char c) { return !IsNewline(c); }

    // On the login desktop a line break cannot be delivered as text: Windows PIN
    // providers reject Unicode injection, and the layout path would press
    // Enter. Refuse the draft instead of typing part of it.
    internal static bool RefuseMultiline(bool secure,string text) { return secure && Normalize(text).IndexOf('\n')>=0; }
  }

  // What the *focused control* can do with a line break.
  //
  // The character path is only honest where the receiver can hold the break.
  // Three families drop it while the injector still reports success: a console
  // reads CR as end-of-input, a RichEdit control takes a break only from
  // VK_RETURN, and a single-line EDIT has nowhere to put one. The class name
  // alone is not enough - Windows lets a host control carry its own name
  // (WindowsForms10.RichEdit20W..., WindowsForms10.EDIT...), which is how a real
  // WinForms control lost the break while a prefix test said nothing matched.
  static class TextTarget {
    internal const int MultilineStyle=0x0004;
    internal const int Style=-16;
    static readonly string[] ConsoleClasses=new string[]{ "consolewindowclass","cascadia_hosting_window_class","pseudoconsolewindow" };

    internal static bool IsConsole(string name) { return Array.IndexOf(ConsoleClasses,name)>=0; }
    internal static bool IsRichEdit(string name) { return name.IndexOf("richedit",StringComparison.Ordinal)>=0; }
    internal static bool IsEdit(string name) { return name=="edit" || name.StartsWith("windowsforms10.edit."); }

    // null when the control can take the break, otherwise why it cannot.
    internal static string Undeliverable(string name,bool multiline) {
      string value=(name ?? "").Trim().ToLowerInvariant();
      if(IsConsole(value)) return "console_line_input";
      if(IsRichEdit(value)) return "control_drops_line_breaks";
      if(IsEdit(value) && !multiline) return "single_line_control";
      return null;
    }

    // The control that will receive the text is the focus window of the
    // foreground thread. Unreadable means unknown, and an unknown target stays
    // deliverable: only a known refusal may refuse a draft.
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int left,top,right,bottom; }
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO {
      public int cbSize,flags; public IntPtr hwndActive,hwndFocus,hwndCapture,hwndMenuOwner,hwndMoveSize,hwndCaret; public RECT caretRect;
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetGUIThreadInfo(uint thread,ref GUITHREADINFO info);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="GetClassNameW")] static extern int GetClassName(IntPtr window,StringBuilder name,int capacity);
    [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr window,int index);

    internal static bool TryRead(out string name,out bool multiline) {
      name=""; multiline=false;
      var info=new GUITHREADINFO(); info.cbSize=Marshal.SizeOf(typeof(GUITHREADINFO));
      IntPtr foreground=GetForegroundWindow();
      uint process; uint thread=GetWindowThreadProcessId(foreground,out process);
      if(thread==0 || !GetGUIThreadInfo(thread,ref info)) return false;
      IntPtr focus=info.hwndFocus!=IntPtr.Zero ? info.hwndFocus : foreground;
      if(focus==IntPtr.Zero) return false;
      var buffer=new StringBuilder(256);
      if(GetClassName(focus,buffer,buffer.Capacity)<=0) return false;
      name=buffer.ToString();
      multiline=(GetWindowLongPtr(focus,Style).ToInt64() & MultilineStyle)!=0;
      return true;
    }
  }

  sealed class Host {
    static Dictionary<string,object> ReadConfig(string encoded) {
      return new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(Convert.FromBase64String(encoded)));
    }
    static string S(Dictionary<string,object> d,string k) { return Convert.ToString(d[k]); }
    static int I(Dictionary<string,object> d,string k) { return Convert.ToInt32(d[k]); }
    static int Main(string[] args) {
      try {
        using(var identity=WindowsIdentity.GetCurrent()) {
          if(args.Length==1 && args[0]=="--probe") {
            int session=N.ConsoleSession();
            // 5 = no active console session yet (boot/logon UI not present).
            if(session<0) return 5;
            bool system=identity.IsSystem;
            bool sameUser=Process.GetCurrentProcess().SessionId==session
              && String.Equals(identity.Name,N.SessionAccount(session),StringComparison.OrdinalIgnoreCase);
            string sid=system ? N.SessionIdentity(session) : sameUser ? identity.User.Value : "";
            // 4 = this process cannot act as SYSTEM on an unattended console.
            // 6 = the SYSTEM token query failed for another reason (permission or
            // a WTS failure), which must not be misread as "not logged in".
            if(String.IsNullOrEmpty(sid)) return system ? 6 : 4;
            Console.WriteLine(new JavaScriptSerializer().Serialize(new { session_id=session, user_sid=sid, is_system=system }));
            return 0;
          }
          if(!identity.IsSystem || args.Length!=2) return 3;
          if(args[0]=="--agent") { Agent(ReadConfig(args[1])); return 0; }
          if(args[0]=="--supervise") { Supervise(ReadConfig(args[1])); return 0; }
        }
      } catch(Exception) { return 2; }
      return 3;
    }
    static void Shutdown(Dictionary<string,object> config) {
      try {
        using(var pipe=new NamedPipeClientStream(".",S(config,"pipe_name"),PipeDirection.Out)) {
          pipe.Connect(1000);
          byte[] body=Encoding.UTF8.GetBytes("{\"operation\":\"shutdown\",\"args\":{}}");
          byte[] prefix=BitConverter.GetBytes(body.Length);
          pipe.Write(prefix,0,4);pipe.Write(body,0,body.Length);pipe.Flush();
        }
      } catch {}
    }
    static void Supervise(Dictionary<string,object> config) {
      config["supervisor_pid"]=Process.GetCurrentProcess().Id;
      string encoded=Convert.ToBase64String(Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(config)));
      Process child=null;
      try {
        using(var worker=Process.GetProcessById(I(config,"worker_pid"))) {
          while(!worker.HasExited) {
            int session=I(config,"session_id");
            if(N.ConsoleSession()!=session || N.SessionIdentity(session)!=S(config,"user_sid")) break;
            if(child==null || child.HasExited) {
              if(child!=null) child.Dispose();
              child=N.SpawnSession(session,encoded);
            }
            Thread.Sleep(500);
          }
        }
      } finally {
        Shutdown(config);
        if(child!=null) {
          if(!child.WaitForExit(2000)) child.Kill();
          child.Dispose();
        }
      }
    }
// The supervisor and the Workbench worker own this process. Either going away
// leaves nothing that can send `shutdown`, so without this check the desktop host
// blocks on its control pipe for as long as the user stays signed in - the session-1
// zombie an upgrade leaves behind. A recorded start time is compared when it can be
// read, so a pid recycled by an unrelated process counts as gone.
// Releases keys and buttons that a crash or a vanished owner would otherwise leave
// held down. Best effort on purpose: a failed release must never keep the host up.
static void ReleaseInput(Desktop native, bool force=false) {
  try { if(native!=null && (force || native.NeedsReset())) { using(new InputDesktop()) native.Reset(); } } catch {}
}
static DateTime? StartStamp(int pid) {
  if(pid<=0) return null;
  try { using(var p=Process.GetProcessById(pid)) { if(p.HasExited) return null; return p.StartTime; } }
  catch { return null; }
}
static bool Alive(int pid, DateTime? startedAt) {
  if(pid<=0) return false;
  try {
    using(var p=Process.GetProcessById(pid)) {
      if(p.HasExited) return false;
      if(!startedAt.HasValue) return true;
      try { return p.StartTime==startedAt.Value; } catch { return true; }
    }
  } catch { return false; }
}
    static void Agent(Dictionary<string,object> config) {
      int session=I(config,"session_id");
      if(Process.GetCurrentProcess().SessionId!=session || N.SessionIdentity(session)!=S(config,"user_sid")) return;
      N.SetProcessDpiAwarenessContext(new IntPtr(-4));
      var acl=new PipeSecurity();
      acl.SetAccessRuleProtection(true,false);
      acl.SetOwner(new SecurityIdentifier("S-1-5-18"));
      acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier("S-1-5-18"),PipeAccessRights.FullControl,AccessControlType.Allow));
      var native=new Desktop();
      var json=new JavaScriptSerializer { MaxJsonLength=8000000, RecursionLimit=16 };
      var guard=new object();
      int supervisorPid=I(config,"supervisor_pid"), workerPid=I(config,"worker_pid");
      DateTime? supervisorStart=StartStamp(supervisorPid);
      DateTime? workerStart=StartStamp(workerPid);
      using(var watchdog=new Timer(delegate(object unused) {
        lock(guard) {
          bool leaving;
          try { leaving=(supervisorPid>0 && !Alive(supervisorPid,supervisorStart)) ||
            (workerPid>0 && !Alive(workerPid,workerStart)); } catch { leaving=false; }
          ReleaseInput(native, leaving);
          if(leaving) Environment.Exit(0);
        }
      },null,500,500)) {
      while(N.ConsoleSession()==session && N.SessionIdentity(session)==S(config,"user_sid")) {
        using(var pipe=new NamedPipeServerStream(S(config,"pipe_name"),PipeDirection.InOut,1,PipeTransmissionMode.Byte,
          PipeOptions.Asynchronous,65536,65536,acl)) {
          pipe.WaitForConnection();
          try {
            uint client;
            if(N.ConsoleSession()!=session || N.SessionIdentity(session)!=S(config,"user_sid") ||
               !N.GetNamedPipeClientProcessId(pipe.SafePipeHandle.DangerousGetHandle(),out client)) throw new InvalidOperationException();
            int length=BitConverter.ToInt32(Read(pipe,4),0);
            if(length<=0 || length>32768) throw new InvalidOperationException();
            byte[] received=Read(pipe,length);
            // Named-pipe impersonation is valid only AFTER the first client
            // write. Reading a bounded envelope does not authorize any action.
            string caller="";
            pipe.RunAsClient(delegate { caller=WindowsIdentity.GetCurrent().User.Value; });
            if(caller!="S-1-5-18") throw new InvalidOperationException();
            var body=json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(received));
            if(body.Count!=2 || !body.ContainsKey("operation") || !body.ContainsKey("args")) throw new InvalidOperationException();
            var a=body["args"] as Dictionary<string,object>;
            if(a==null) throw new InvalidOperationException();
            int clientSession=Process.GetProcessById((int)client).SessionId;
            if(S(body,"operation")=="shutdown" && clientSession==0 && client==(uint)I(config,"supervisor_pid")) {
              lock(guard) { ReleaseInput(native, true); }
              return;
            }
            if(clientSession!=0 || client!=(uint)I(config,"worker_pid")) throw new InvalidOperationException();
            object result;
            lock(guard) { using(new InputDesktop()) { result=native.Run(S(body,"operation"),a); } }
            Write(pipe,json.Serialize(new { ok=true, result=result }));
          } catch(DesktopLockedException) {
            try { Write(pipe,json.Serialize(new { ok=false, error_code="desktop_locked", status=423 })); } catch {}
          } catch(HostRefusedException e) {
            // A named refusal (nothing was typed) rather than a generic host
            // failure: the caller can tell the panel which text it could not send.
            try { Write(pipe,json.Serialize(new { ok=false, error_code=e.Code, status=e.Status })); } catch {}
          } catch(Exception e) {
            SafeLog(S(config,"host_executable"),"desktop-request-failed",e);
            try { Write(pipe,json.Serialize(new { ok=false, error_code="desktop_secure_host_unavailable" })); } catch {}
          }
        }
      }
      }
    }
    static void SafeLog(string path,string code,Exception e) {
      try {
        File.AppendAllText(Path.Combine(Path.GetDirectoryName(path),"host-events.jsonl"),
          new JavaScriptSerializer().Serialize(new { at=DateTime.UtcNow.ToString("o"),code=code,
            error_type=e.GetType().Name,os_error=e is Win32Exception ? ((Win32Exception)e).NativeErrorCode : 0 })+"\n");
      } catch {}
    }
    static byte[] Read(Stream stream,int count) {
      var b=new byte[count]; int offset=0;
      while(offset<count) {
        var pending=stream.BeginRead(b,offset,count-offset,null,null);
        int n;
        using(pending.AsyncWaitHandle) {
          if(!pending.AsyncWaitHandle.WaitOne(3500)) throw new IOException();
          n=stream.EndRead(pending);
        }
        if(n<=0) throw new IOException(); offset+=n;
      }
      return b;
    }
    static void Write(Stream stream,string value) {
      byte[] b=Encoding.UTF8.GetBytes(value);
      if(b.Length>8000000) throw new IOException();
      var prefix=BitConverter.GetBytes(b.Length);
      stream.Write(prefix,0,4);
      var pending=stream.BeginWrite(b,0,b.Length,null,null);
      using(pending.AsyncWaitHandle) {
        if(!pending.AsyncWaitHandle.WaitOne(3500)) throw new IOException();
        stream.EndWrite(pending);
      }
      stream.Flush();
    }
    sealed class DesktopLockedException : Exception {}
    sealed class InputDesktop : IDisposable {
      readonly IntPtr before, current;
      public InputDesktop() {
        before=N.GetThreadDesktop(N.GetCurrentThreadId());
        current=N.OpenInputDesktop(0,false,0x01ff);
        if(current==IntPtr.Zero) throw new Win32Exception();
        if(!N.SetThreadDesktop(current)) { N.CloseDesktop(current); throw new Win32Exception(); }
      }
      public void Dispose() {
        // GDI objects are disposed before leaving this scope. Never SwitchDesktop.
        N.SetThreadDesktop(before); N.CloseDesktop(current);
      }
    }
    sealed class Desktop {
      readonly HashSet<int> keys=new HashSet<int>();
      readonly HashSet<int> buttons=new HashSet<int>();
      DateTime lastInput=DateTime.UtcNow;
      // The release rule is pure so the shipping semantics can be executed by a test:
// the periodic tick honours the 3 s idle gate, an exit does not.
public static bool ShouldReleaseKeys(bool held, double idleSeconds, bool force) { return held && (force || idleSeconds>=3); }
public bool NeedsReset() { return ShouldReleaseKeys(keys.Count>0 || buttons.Count>0, (DateTime.UtcNow-lastInput).TotalSeconds, false); }
      public object Run(string op,Dictionary<string,object> a) {
        if(op=="status") {
          if(a.Count!=0) throw new InvalidOperationException();
          return new { available=true, interactive=true, locked=N.Locked(), secure_desktop=N.Secure(), session_id=Process.GetCurrentProcess().SessionId };
        }
        if(op=="displays") {
          if(a.Count!=0) throw new InvalidOperationException();
          var rows=new List<object>();
          foreach(var screen in System.Windows.Forms.Screen.AllScreens) {
            var b=screen.Bounds;
            rows.Add(new { id=screen.DeviceName, x=b.X, y=b.Y, width=b.Width, height=b.Height, primary=screen.Primary });
          }
          if(rows.Count==0) throw new InvalidOperationException();
          return new { displays=rows };
        }
        if(op=="cursor") {
          if(a.Count!=0) throw new InvalidOperationException();
          N.POINT p; if(!N.GetCursorPos(out p)) throw new Win32Exception();
          return new { x=p.x, y=p.y, visible=true };
        }
        if(op=="capture") {
          if(a.Count!=6) throw new InvalidOperationException();
          int x=I(a,"x"), y=I(a,"y"), w=I(a,"width"), h=I(a,"height"), ow=I(a,"output_width"), oh=I(a,"output_height");
          if(w<=0 || h<=0 || w>16000 || h>16000 || ow<=0 || oh<=0 || ow>3840 || oh>2160 || (long)ow*oh > 3840L*2160L) throw new InvalidOperationException();
          var bounds=new Rectangle(N.GetSystemMetrics(76),N.GetSystemMetrics(77),N.GetSystemMetrics(78),N.GetSystemMetrics(79));
          if(!bounds.Contains(new Rectangle(x,y,w,h))) throw new InvalidOperationException();
          IntPtr screen=N.GetDC(IntPtr.Zero), dest=IntPtr.Zero;
          try {
            using(var bmp=new Bitmap(ow,oh,PixelFormat.Format24bppRgb)) {
              using(var g=Graphics.FromImage(bmp)) {
                try {
                  dest=g.GetHdc(); N.SetStretchBltMode(dest,4);
                  if(!N.StretchBlt(dest,0,0,ow,oh,screen,x,y,w,h,0x40cc0020)) throw new Win32Exception();
                } finally { if(dest!=IntPtr.Zero) { g.ReleaseHdc(dest); dest=IntPtr.Zero; } }
              }
              using(var output=new MemoryStream()) {
                bmp.Save(output,ImageFormat.Png);
                if(output.Length>5500000) throw new InvalidOperationException();
                return new { image=Convert.ToBase64String(output.ToArray()) };
              }
            }
          } finally { if(screen!=IntPtr.Zero) N.ReleaseDC(IntPtr.Zero,screen); }
        }
        if(op=="reset") { if(a.Count!=0) throw new InvalidOperationException(); Reset(); return new { injected=true }; }
        if(op!="input") throw new InvalidOperationException();
        // Input is intentionally injected onto the Winlogon (locked) and secure
        // desktops: that is the supported Windows path by which an authorised
        // remote user dismisses the lock screen, types a password and confirms a
        // UAC prompt. Windows still performs its own authentication — the bridge
        // only supplies the keyboard/mouse channel, exactly like a physical
        // keyboard, and never reads, stores or replays credentials. A genuine OS
        // rejection still surfaces as a Win32Exception (mapped to
        // desktop_secure_host_unavailable), which is distinct from the locked /
        // secure *state* reported by the status operation.
        lastInput=DateTime.UtcNow;
        string kind=S(a,"kind");
        if(kind=="move" || kind=="down" || kind=="wheel") {
          int x=I(a,"px"),y=I(a,"py");
          var bounds=new Rectangle(N.GetSystemMetrics(76),N.GetSystemMetrics(77),N.GetSystemMetrics(78),N.GetSystemMetrics(79));
          if(!bounds.Contains(x,y)) throw new InvalidOperationException();
          if(!N.SetCursorPos(x,y)) throw new Win32Exception();
          // Read-back is informational: SetCursorPos already succeeded, and the OS may clamp the pointer or the local user may move it in the same millisecond.
        }
        if(kind=="down" || kind=="up") {
          int button=S(a,"button")=="left" ? 0 : S(a,"button")=="right" ? 1 : S(a,"button")=="middle" ? 2 : -1;
          if(button<0) throw new InvalidOperationException();
          if(kind=="down") { Mouse(new uint[]{2,8,32}[button],0); buttons.Add(button); }
          else if(buttons.Contains(button)) { Mouse(new uint[]{4,16,64}[button],0); buttons.Remove(button); }
        } else if(kind=="wheel") {
          int delta=I(a,"delta"); if(delta < -1200 || delta>1200) throw new InvalidOperationException();
          Mouse(a.ContainsKey("horizontal") && Convert.ToBoolean(a["horizontal"]) ? 0x1000u : 0x800u,unchecked((uint)delta));
        } else if(kind=="key_down" || kind=="key_up") {
          int vk=I(a,"vk"); uint flags=(a.ContainsKey("extended") && Convert.ToBoolean(a["extended"])) ? 1u : 0u;
          if(vk<=0 || vk>255) throw new InvalidOperationException();
          // Secure attention is owned by Windows; this bridge never synthesizes it.
          if(kind=="key_down") { Key(vk,0,flags); keys.Add(vk); }
          else if(keys.Contains(vk)) { Key(vk,0,flags|2); keys.Remove(vk); }
        } else if(kind=="lock") {
          if(!N.LockWorkStation()) throw new Win32Exception();
        } else if(kind=="text") {
          string text=S(a,"text"); if(text.Length>4096) throw new InvalidOperationException();
          // A draft newline is a line-break character, not a keystroke. The
          // login desktop can carry neither (PIN providers reject Unicode, and
          // the layout path would press Enter), so a multiline draft there is
          // refused by name instead of typed partially.
          //
          // The draft may be longer than this event, so a segment carries
          // whether its draft holds a break; the first segment of a long draft
          // holds none and would otherwise land before the refusal.
          bool draftHasBreak=TextPlan.Normalize(text).IndexOf('\n')>=0
            || (a.ContainsKey("draft_line_break") && Convert.ToBoolean(a["draft_line_break"]));
          if(draftHasBreak) {
            if(N.Secure()) throw new HostRefusedException("desktop_text_multiline_unsupported",422);
            string targetName; bool targetMultiline;
            if(TextTarget.TryRead(out targetName,out targetMultiline) && TextTarget.Undeliverable(targetName,targetMultiline)!=null)
              throw new HostRefusedException("desktop_text_multiline_unsupported",422);
          }
          foreach(TextPlan.Unit unit in TextPlan.Units(text)) {
            if(unit.Kind==TextPlan.KeyPress) { Key(9,0,0); Key(9,0,2); }
            else { TextCharacter(unit.Value); }
          }
        } else if(kind!="move") throw new InvalidOperationException();
        return new { injected=true };
      }
      public void Reset() {
        foreach(int k in keys) Key(k,0,2u | (k==163 || k==165 || k>=33 && k<=46 || k==91 || k==92 ? 1u : 0u)); keys.Clear();
        foreach(int b in buttons) Mouse(new uint[]{4,16,64}[b],0); buttons.Clear();
      }
      static void Key(int vk,int scan,uint flags) {
        if(scan==0 && vk>0) scan=(int)N.MapVirtualKey((uint)vk,0);
        var i=new N.INPUT { type=1 }; i.value.key=new N.KEY { vk=(ushort)vk, scan=(ushort)scan, flags=flags };
        N.Send(i);
      }
      static void TextCharacter(char c) {
        // Windows PIN providers reject VK_PACKET even when SendInput reports
        // success. On the login desktop use its active keyboard layout for
        // representable characters, retaining Unicode for unmapped characters.
        if(N.Secure() && TextPlan.MapsWithKeyboardLayout(c)) {
          uint process; uint thread=N.GetWindowThreadProcessId(N.GetForegroundWindow(),out process);
          short mapping=N.VkKeyScanEx(c,N.GetKeyboardLayout(thread));
          if(mapping!=-1 && (mapping & 0xf800)==0) {
            int modifiers=(mapping>>8)&7;
            var pressed=new List<int>();
            try {
              int[] codes={16,17,18};
              for(int bit=0;bit<3;bit++) {
                if((modifiers & (1<<bit))!=0 && (N.GetAsyncKeyState(codes[bit]) & 0x8000)==0) {
                  Key(codes[bit],0,0); pressed.Add(codes[bit]);
                }
              }
              Key(mapping & 255,0,0); Key(mapping & 255,0,2);
              return;
            } finally { for(int i=pressed.Count-1;i>=0;i--) Key(pressed[i],0,2); }
          }
        }
        Key(0,c,4); Key(0,c,6);
      }
      static void Mouse(uint flags,uint data) {
        var i=new N.INPUT { type=0 }; i.value.mouse=new N.MOUSE { flags=flags, data=data }; N.Send(i);
      }
    }
    static class N {
      [StructLayout(LayoutKind.Sequential)] internal struct POINT { public int x,y; }
      [StructLayout(LayoutKind.Sequential)] internal struct MOUSE { public int x,y; public uint data,flags,time; public UIntPtr extra; }
      [StructLayout(LayoutKind.Sequential)] internal struct KEY { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
      [StructLayout(LayoutKind.Explicit)] internal struct UNION { [FieldOffset(0)] public MOUSE mouse; [FieldOffset(0)] public KEY key; }
      [StructLayout(LayoutKind.Sequential)] internal struct INPUT { public uint type; public UNION value; }
      [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct STARTUP { public int cb; public string reserved,desktop,title; public int x,y,w,h,cx,cy,fill,flags; public short show,reserved2; public IntPtr reservedPtr,input,output,error; }
      [StructLayout(LayoutKind.Sequential)] struct PROCESS { public IntPtr process,thread; public uint pid,tid; }
      [StructLayout(LayoutKind.Sequential)] struct LUID { public uint low; public int high; }
      [StructLayout(LayoutKind.Sequential)] struct PRIVILEGES { public int count; public LUID luid; public int attributes; }
      [DllImport("user32.dll",SetLastError=true)] internal static extern IntPtr OpenInputDesktop(uint f,bool inherit,uint access);
      [DllImport("user32.dll",SetLastError=true)] internal static extern bool SetThreadDesktop(IntPtr desktop);
      [DllImport("user32.dll")] internal static extern IntPtr GetThreadDesktop(uint thread);
      [DllImport("user32.dll")] internal static extern bool CloseDesktop(IntPtr desktop);
      [DllImport("user32.dll")] internal static extern bool SetProcessDpiAwarenessContext(IntPtr value);
      [DllImport("kernel32.dll")] internal static extern uint GetCurrentThreadId();
      [DllImport("kernel32.dll")] internal static extern int WTSGetActiveConsoleSessionId();
      [DllImport("kernel32.dll",SetLastError=true)] internal static extern bool GetNamedPipeClientProcessId(IntPtr pipe,out uint pid);
      [DllImport("user32.dll",SetLastError=true)] internal static extern bool SetCursorPos(int x,int y);
      [DllImport("user32.dll",SetLastError=true)] internal static extern bool GetCursorPos(out POINT point);
      [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
      [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
      [DllImport("user32.dll")] internal static extern IntPtr GetKeyboardLayout(uint thread);
      [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="VkKeyScanExW")] internal static extern short VkKeyScanEx(char value,IntPtr layout);
      [DllImport("user32.dll")] internal static extern short GetAsyncKeyState(int key);
      [DllImport("user32.dll")] internal static extern uint MapVirtualKey(uint code,uint kind);
      [DllImport("user32.dll",SetLastError=true)] internal static extern bool LockWorkStation();
      [DllImport("user32.dll")] internal static extern int GetSystemMetrics(int i);
      [DllImport("user32.dll")] internal static extern IntPtr GetDC(IntPtr window);
      [DllImport("user32.dll")] internal static extern int ReleaseDC(IntPtr window,IntPtr dc);
      [DllImport("gdi32.dll")] internal static extern int SetStretchBltMode(IntPtr dc,int mode);
      [DllImport("gdi32.dll",SetLastError=true)] internal static extern bool StretchBlt(IntPtr d,int x,int y,int w,int h,IntPtr s,int sx,int sy,int sw,int sh,uint rop);
      [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,INPUT[] inputs,int size);
      [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h,int n,StringBuilder b,int length,out int needed);
      [DllImport("wtsapi32.dll",SetLastError=true)] static extern bool WTSQueryUserToken(int session,out IntPtr token);
      [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformation(IntPtr server,int session,int info,out IntPtr buffer,out int bytes);
      [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr b);
      [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
      [DllImport("advapi32.dll",SetLastError=true)] static extern bool DuplicateTokenEx(IntPtr token,uint access,IntPtr attr,int level,int type,out IntPtr copy);
      [DllImport("advapi32.dll",SetLastError=true)] static extern bool SetTokenInformation(IntPtr token,int info,ref int value,int length);
      [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool LookupPrivilegeValue(string system,string name,out LUID luid);
      [DllImport("advapi32.dll",SetLastError=true)] static extern bool AdjustTokenPrivileges(IntPtr token,bool disable,ref PRIVILEGES state,int length,IntPtr before,IntPtr size);
      [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessAsUser(IntPtr token,string app,StringBuilder command,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref STARTUP startup,out PROCESS process);
      [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
      internal static int ConsoleSession() { return WTSGetActiveConsoleSessionId(); }
      internal static string SessionSid(int session) { int error; return SessionSid(session, out error); }
      internal static string SessionSid(int session, out int error) {
        error=0; IntPtr token;
        if(!WTSQueryUserToken(session,out token)) { error=Marshal.GetLastWin32Error(); return ""; }
        try { using(var id=new WindowsIdentity(token)) return id.User.Value; } finally { CloseHandle(token); }
      }
      // A console session with nobody signed in (cold boot, signed out) is a
      // supported remote-desktop target: every request switches this thread to
      // the input desktop, so the remote user signs in through the Winlogon
      // desktop like a physical keyboard. Windows reports that state as
      // ERROR_NO_TOKEN (1008) or ERROR_NOT_LOGGED_ON (1245); any other failure
      // stays empty so a real WTS fault is never mistaken for "not logged in".
      internal const string PreLogon="pre-logon";
      internal static string SessionIdentity(int session) {
        int error;
        string sid=SessionSid(session,out error);
        return !String.IsNullOrEmpty(sid) ? sid : ((error==1008 || error==1245) ? PreLogon : "");
      }
      [DllImport("wtsapi32.dll",CharSet=CharSet.Unicode,EntryPoint="WTSQuerySessionInformationW",SetLastError=true)]
      static extern bool QuerySessionString(IntPtr server,int session,int info,out IntPtr buffer,out int bytes);
      internal static string SessionAccount(int session) {
        string user=SessionString(session,5), domain=SessionString(session,7);
        return String.IsNullOrEmpty(domain) ? user : domain + (char)92 + user;
      }
      static string SessionString(int session,int field) {
        IntPtr buffer; int bytes;
        if(!QuerySessionString(IntPtr.Zero,session,field,out buffer,out bytes)) throw new Win32Exception();
        try { return Marshal.PtrToStringUni(buffer) ?? ""; }
        finally { WTSFreeMemory(buffer); }
      }
      internal static void Send(INPUT i) { if(SendInput(1,new[]{i},Marshal.SizeOf(typeof(INPUT)))!=1) throw new Win32Exception(); }
      internal static bool Secure() {
        var name=new StringBuilder(256); int length;
        if(!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()),2,name,512,out length)) throw new Win32Exception();
        return !String.Equals(name.ToString(),"Default",StringComparison.OrdinalIgnoreCase);
      }
      internal static bool Locked() {
        IntPtr b; int bytes;
        if(!WTSQuerySessionInformation(IntPtr.Zero,Process.GetCurrentProcess().SessionId,25,out b,out bytes)) return Secure();
        try { return Secure() || (bytes>=20 && Marshal.ReadInt32(b,0)==1 && Marshal.ReadInt32(b,16)==0); }
        finally { WTSFreeMemory(b); }
      }
      internal static Process SpawnSession(int session,string configPath) {
        IntPtr token=IntPtr.Zero,copy=IntPtr.Zero;
        try {
          if(!OpenProcessToken(Process.GetCurrentProcess().Handle,0xF01FF,out token)) throw new Win32Exception();
          foreach(string name in new[]{"SeTcbPrivilege","SeAssignPrimaryTokenPrivilege","SeIncreaseQuotaPrivilege"}) {
            var state=new PRIVILEGES { count=1,attributes=2 };
            if(!LookupPrivilegeValue(null,name,out state.luid) || !AdjustTokenPrivileges(token,false,ref state,0,IntPtr.Zero,IntPtr.Zero)) throw new Win32Exception();
          }
          if(!DuplicateTokenEx(token,0xF01FF,IntPtr.Zero,2,1,out copy) || !SetTokenInformation(copy,12,ref session,4)) throw new Win32Exception();
          string exe=System.Reflection.Assembly.GetExecutingAssembly().Location;
          var startup=new STARTUP { cb=Marshal.SizeOf(typeof(STARTUP)),desktop="winsta0\\default" };
          PROCESS p;
          if(!CreateProcessAsUser(copy,exe,new StringBuilder("\""+exe+"\" --agent \""+configPath+"\""),IntPtr.Zero,IntPtr.Zero,false,0x08000000,IntPtr.Zero,Path.GetDirectoryName(exe),ref startup,out p)) throw new Win32Exception();
          CloseHandle(p.thread); CloseHandle(p.process); return Process.GetProcessById((int)p.pid);
        } finally { if(copy!=IntPtr.Zero) CloseHandle(copy); if(token!=IntPtr.Zero) CloseHandle(token); }
      }
    }
  }
}
