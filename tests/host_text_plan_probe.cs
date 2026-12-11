// Control-level probe for the shipped host text plan.
//
// Compiled together with standalone_desktop/host.cs (see
// tests/standalone_desktop_host_text_plan_test.py) so the plan under test is the
// plan the product ships. It reports, as one JSON object on stdout:
//   * the units the plan produces for a draft with a newline and with a tab,
//   * what a real multiline EDIT control, a real single-line EDIT control and a
//     RichEdit control do with exactly those characters, and
//   * the login-desktop decisions (refusal, layout mapping).
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

namespace HashiDesktop {
  static class Probe {
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateWindowExW(int ex,string cls,string name,int style,
      int x,int y,int w,int h,IntPtr parent,IntPtr menu,IntPtr inst,IntPtr param);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr h,uint msg,IntPtr w,IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool SetWindowTextW(IntPtr h,string t);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h,StringBuilder b,int max);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtrW(IntPtr h,int index);
    [DllImport("user32.dll")] static extern short VkKeyScanEx(char c,IntPtr layout);
    [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryW(string name);

    const int WS_POPUP=unchecked((int)0x80000000), WS_BORDER=0x00800000, ES_MULTILINE=0x0004, ES_AUTOVSCROLL=0x0040;
    const uint WM_CHAR=0x0102;
    const int GWL_STYLE=-16;

    static string Hex(string s) {
      if(s.Length==0) return "<empty>";
      var parts=new List<string>();
      foreach(char c in s) parts.Add(((int)c).ToString("X4"));
      return string.Join(" ",parts.ToArray());
    }

    static IntPtr Make(string cls,bool multiline) {
      int style=WS_POPUP|WS_BORDER|(multiline ? ES_MULTILINE|ES_AUTOVSCROLL : 0);
      return CreateWindowExW(0,cls,"",style,20,20,320,160,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);
    }

    static string Read(IntPtr h) { var b=new StringBuilder(4096); GetWindowTextW(h,b,4096); return Hex(b.ToString()); }

    static string Type(string cls,bool multiline,string text) {
      IntPtr h=Make(cls,multiline);
      if(h==IntPtr.Zero) return "create-failed-"+Marshal.GetLastWin32Error();
      try {
        foreach(TextPlan.Unit unit in TextPlan.Units(text)) {
          if(unit.Kind==TextPlan.Character) SendMessageW(h,WM_CHAR,(IntPtr)(int)unit.Value,(IntPtr)1);
        }
        return Read(h);
      } finally { DestroyWindow(h); }
    }

    static string Seed(string cls,bool multiline,string text) {
      IntPtr h=Make(cls,multiline);
      if(h==IntPtr.Zero) return "create-failed-"+Marshal.GetLastWin32Error();
      try { SetWindowTextW(h,text); return Read(h); }
      finally { DestroyWindow(h); }
    }

    static string StyleOf(string cls,bool multiline) {
      IntPtr h=Make(cls,multiline);
      if(h==IntPtr.Zero) return "create-failed-"+Marshal.GetLastWin32Error();
      try {
        long style=(long)GetWindowLongPtrW(h,GWL_STYLE);
        return ((style & ES_MULTILINE)!=0) ? "ES_MULTILINE" : "single-line";
      } finally { DestroyWindow(h); }
    }

    static List<object> Units(string text) {
      var list=new List<object>();
      foreach(TextPlan.Unit unit in TextPlan.Units(text)) {
        list.Add(new object[]{ unit.Kind==TextPlan.KeyPress ? "key" : "char", (int)unit.Value });
      }
      return list;
    }

    internal static int Run() {
      LoadLibraryW("Msftedit.dll");
      var report=new Dictionary<string,object> {
        { "unit_newline", Units("a\nb") },
        { "unit_crlf", Units("a\r\nb") },
        { "unit_tab", Units("a\tb") },
        { "refuse_secure_multiline", TextPlan.RefuseMultiline(true,"a\nb") },
        { "refuse_secure_crlf", TextPlan.RefuseMultiline(true,"a\r\nb") },
        { "refuse_secure_single_line", TextPlan.RefuseMultiline(true,"ab") },
        { "refuse_plain_multiline", TextPlan.RefuseMultiline(false,"a\nb") },
        { "layout_maps_cr", TextPlan.MapsWithKeyboardLayout('\r') },
        { "layout_maps_lf", TextPlan.MapsWithKeyboardLayout('\n') },
        { "layout_maps_a", TextPlan.MapsWithKeyboardLayout('a') },
        { "vk_key_scan_cr", (int)VkKeyScanEx('\r',GetKeyboardLayout(GetCurrentThreadId())) },
        { "multiline_style", StyleOf("EDIT",true) },
        { "single_style", StyleOf("EDIT",false) },
        { "multiline_type", Type("EDIT",true,"a\nb") },
        { "single_type", Type("EDIT",false,"a\nb") },
        { "single_seed", Seed("EDIT",false,"a\r\nb") },
        { "richedit_type", Type("RICHEDIT50W",true,"a\nb") },
        // The class a host control really carries: WinForms names its own window
        // after the control it wraps, so a prefix test sees neither of these.
        { "winforms_richedit", TextTarget.Undeliverable("WindowsForms10.RichEdit20W.app.0.2d5a2b1",true) },
        { "winforms_single_edit", TextTarget.Undeliverable("WindowsForms10.EDIT.app.0.2d5a2b1",false) },
        { "winforms_multiline_edit", TextTarget.Undeliverable("WindowsForms10.EDIT.app.0.2d5a2b1",true) },
        { "plain_multiline_edit", TextTarget.Undeliverable("EDIT",true) },
        { "plain_single_edit", TextTarget.Undeliverable("Edit",false) },
        { "console_target", TextTarget.Undeliverable("ConsoleWindowClass",false) },
        { "terminal_target", TextTarget.Undeliverable("CASCADIA_HOSTING_WINDOW_CLASS",false) },
        { "richedit_narrow", TextTarget.Undeliverable("RichEdit20W",true) },
        { "unknown_target", TextTarget.Undeliverable("Chrome_WidgetWin_1",false) }
      };
      Console.Out.Write(new JavaScriptSerializer().Serialize(report));
      return 0;
    }
  }

  sealed class ProbeEntry { static int Main(string[] args) { return Probe.Run(); } }
}
