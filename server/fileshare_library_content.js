import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { FileShareError } from './fileshare_store.js';
// Derived text only; the existing File Share index owns membership and deletion.
export class FileLibraryContent {
  constructor(root) { this.pathname=path.join(root,'content.sqlite'); }
  use(action) {
    if(fs.existsSync(this.pathname)&&fs.lstatSync(this.pathname).isSymbolicLink())
      throw new FileShareError('fileshare_index_unreadable','The content index has been preserved.',500);
    let db;
    try {
      db=new DatabaseSync(this.pathname);
      db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2000; PRAGMA secure_delete=ON; CREATE VIRTUAL TABLE IF NOT EXISTS segments USING fts5(file_id UNINDEXED, locator UNINDEXED, text, tokenize='trigram');");
      db.exec("INSERT INTO segments(segments,rank) VALUES('secure-delete',1)");
      return action(db);
    } catch(error) {
      if(error instanceof FileShareError)throw error;
      if(/database or disk is full/i.test(String(error.message)))throw new FileShareError('fileshare_quota_exceeded','The search index storage limit has been reached.',413);
      throw new FileShareError('fileshare_index_unreadable','Content search is unavailable. Files remain retained.',500);
    } finally { db?.close(); }
  }
  replace(id,segments,{maxBytes}={}) {
    this.use(db=>{
      if(maxBytes!==undefined){const size=Number(db.prepare('PRAGMA page_size').get().page_size),count=Number(db.prepare('PRAGMA page_count').get().page_count),pages=Math.floor(maxBytes/size);if(pages<count)throw new FileShareError('fileshare_quota_exceeded','The search index storage limit has been reached.',413);db.exec('PRAGMA max_page_count='+Math.min(2147483646,pages));}
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM segments WHERE file_id=?').run(id);
        const insert=db.prepare('INSERT INTO segments(file_id,locator,text) VALUES(?,?,?)');
        for(const segment of segments)insert.run(id,JSON.stringify(segment.locator),segment.text);
        db.exec('COMMIT');
      } catch(error){db.exec('ROLLBACK');throw error;}
    });
  }
  remove(id) { if(fs.existsSync(this.pathname))this.use(db=>{db.prepare('DELETE FROM segments WHERE file_id=?').run(id);db.exec('PRAGMA wal_checkpoint(TRUNCATE)');}); }
  read(id,{offset=0,limit=100,locator}={}) {
    if(!fs.existsSync(this.pathname))return [];
    return this.use(db=>{
      if(locator){const target=db.prepare('SELECT rowid FROM segments WHERE file_id=? AND locator=? LIMIT 1').get(id,JSON.stringify(locator));if(target){const count=Number(db.prepare('SELECT count(*) AS n FROM segments WHERE file_id=? AND rowid<?').get(id,target.rowid).n);offset=Math.floor(count/limit)*limit;}}
      const rows=db.prepare('SELECT locator,text FROM segments WHERE file_id=? ORDER BY rowid LIMIT ? OFFSET ?').all(id,Math.min(200,limit),offset).map(row=>({locator:JSON.parse(row.locator),text:row.text}));rows.offset=offset;return rows;
    });
  }
  search(tokens) {
    const results=new Map();
    if(!fs.existsSync(this.pathname))return results;
    this.use(db=>{
      for(const token of tokens) {
        const rows=[...token].length>=3
          ? db.prepare('SELECT file_id,locator,text FROM segments WHERE segments MATCH ? GROUP BY file_id,json_extract(locator,\'$.source_key\') LIMIT 20001').all('"'+token.replaceAll('"','""')+'"')
          : db.prepare('SELECT file_id,locator,text FROM segments WHERE instr(lower(text),lower(?))>0 GROUP BY file_id,json_extract(locator,\'$.source_key\') LIMIT 20001').all(token);
        if(rows.length>20000)results.partial=true;
        for(const row of rows.slice(0,20000)) {
          let result=results.get(row.file_id);if(!result)results.set(row.file_id,result={tokens:new Set(),matches:[]});
          result.tokens.add(token);
          if(result.matches.filter(hit=>hit.token===token).length<32) {
            const index=row.text.toLocaleLowerCase().indexOf(token.toLocaleLowerCase());
            result.matches.push({locator:JSON.parse(row.locator),text:row.text.slice(Math.max(0,index-70),Math.max(0,index-70)+240),token});
          }
        }
      }
    });
    return results;
  }
}
