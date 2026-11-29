import {describe,it,expect} from 'vitest';
import {attachmentAccept,attachmentMetadata,attachmentSignature,CHAT_FILE_MAX_BYTES,CSV_ADMIN_ONLY_ERROR,looksLikeCsvFile,looksLikeTextFile} from '../chatAttachmentValidation';
describe('chat attachment boundary checks',()=>{
 it('allows the approved formats at the size boundary',()=>{
  for(const [name,mime] of [['report.pdf','application/pdf'],['photo.JPEG','image/jpeg'],['photo.png','image/png'],['animation.gif','image/gif']])expect(attachmentMetadata(name,mime,CHAT_FILE_MAX_BYTES).byte_size).toBe(CHAT_FILE_MAX_BYTES);
 });
 it('rejects paths, control characters, empty, oversized and mismatched files',()=>{
  for(const args of [['../x.pdf','application/pdf',1],['a\r.pdf','application/pdf',1],['a.svg','image/svg+xml',10],['a.exe','image/png',10],['a.pdf','application/pdf',0],['a.pdf','application/pdf',CHAT_FILE_MAX_BYTES+1],['a.pdf','application/pdf',1.5]])expect(()=>attachmentMetadata(...args as [unknown,unknown,unknown])).toThrow();
 });
 it('rejects executable bytes even if the browser says image',()=>{
  expect(attachmentSignature(new Uint8Array([77,90,0,0]),'image/png')).toBe(false);
  expect(attachmentSignature(new TextEncoder().encode('%PDF-1.7'),'application/pdf')).toBe(true);
  expect(attachmentSignature(new TextEncoder().encode('GIF89a'),'image/gif')).toBe(true);
 });
});
describe('HTML files (D-308): DMs only, text bytes only',()=>{
 it('allows .html and .htm in DMs up to 10 MB',()=>{
  expect(attachmentMetadata('page.html','text/html',CHAT_FILE_MAX_BYTES,'dm').mime_type).toBe('text/html');
  expect(attachmentMetadata('OLD.HTM','text/html',10,'dm').filename).toBe('OLD.HTM');
  expect(()=>attachmentMetadata('page.html','text/html',CHAT_FILE_MAX_BYTES+1,'dm')).toThrow('10 MB');
 });
 it('refuses HTML in rooms with the room wording, which does not mention HTML',()=>{
  for(const scope of [undefined,'room'] as const)expect(()=>attachmentMetadata('page.html','text/html',10,scope)).toThrow('Choose a PDF, JPEG, PNG, GIF or WAV voice file.');
  expect(()=>attachmentMetadata('page.exe','application/x-msdownload',10,'dm')).toThrow('Choose a PDF, JPEG, PNG, GIF, HTML or WAV voice file.');
 });
 it('refuses mismatched names and types in DMs',()=>{
  for(const [name,mime] of [['page.htm.exe','text/html'],['page.html','application/xhtml+xml'],['page.svg','image/svg+xml'],['page.html','text/plain'],['report.pdf','text/html']])expect(()=>attachmentMetadata(name,mime,10,'dm')).toThrow();
 });
 it('offers HTML in the DM file picker only',()=>{
  expect(attachmentAccept('dm')).toBe('.pdf,.jpg,.jpeg,.png,.gif,.wav,.html,.htm');
  expect(attachmentAccept('room')).toBe('.pdf,.jpg,.jpeg,.png,.gif,.wav');
 });
 it('accepts UTF-8 text with or without a BOM and without an <html> tag',()=>{
  const text=(s:string)=>new TextEncoder().encode(s);
  expect(attachmentSignature(text('<!doctype html>\r\n<p>Héllo 📈</p>\t\f'),'text/html')).toBe(true);
  expect(attachmentSignature(text('just some notes'),'text/html')).toBe(true);
  expect(attachmentSignature(new Uint8Array([0xef,0xbb,0xbf,...text('<p>bom</p>')]),'text/html')).toBe(true);
  expect(looksLikeTextFile(text('<b>x</b>'))).toBe(true);
 });
 it('refuses bad bytes: NUL, binary, invalid UTF-8, UTF-16 and empty files',()=>{
  const text=(s:string)=>new TextEncoder().encode(s);
  expect(attachmentSignature(text('<p>a\u0000b</p>'),'text/html')).toBe(false);
  expect(attachmentSignature(new Uint8Array([77,90,144,0,3]),'text/html')).toBe(false);
  expect(attachmentSignature(new TextEncoder().encode('%PDF-1.7\n').map((b,i)=>i===8?0x01:b),'text/html')).toBe(false);
  expect(attachmentSignature(new Uint8Array([0x3c,0x70,0xff,0xfe,0x3e]),'text/html')).toBe(false);
  expect(attachmentSignature(new Uint8Array([0xff,0xfe,0x3c,0x00,0x70,0x00]),'text/html')).toBe(false);
  expect(attachmentSignature(new Uint8Array([137,80,78,71,13,10,26,10]),'text/html')).toBe(false);
  expect(attachmentSignature(new Uint8Array([]),'text/html')).toBe(false);
 });
});
describe('CSV files (#544): admins only, DMs and rooms, text bytes only',()=>{
 const utf16=(s:string,le:boolean)=>{
  const out=new Uint8Array(2+s.length*2);
  out[0]=le?0xff:0xfe;out[1]=le?0xfe:0xff;
  for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);out[2+i*2]=le?c&0xff:c>>8;out[3+i*2]=le?c>>8:c&0xff;}
  return out;
 };
 it('allows .csv for admins in both DMs and rooms up to 10 MB and normalizes browser types to text/csv',()=>{
  for(const scope of ['dm','room'] as const){
   for(const mime of ['text/csv','text/csv;charset=utf-8','application/csv','application/vnd.ms-excel','text/plain','']){
    const meta=attachmentMetadata('trades.CSV',mime,CHAT_FILE_MAX_BYTES,scope,true);
    expect(meta).toEqual({filename:'trades.CSV',mime_type:'text/csv',byte_size:CHAT_FILE_MAX_BYTES});
   }
   expect(()=>attachmentMetadata('trades.csv','text/csv',CHAT_FILE_MAX_BYTES+1,scope,true)).toThrow('10 MB');
  }
 });
 it('refuses CSV for non-admins in DMs and rooms with a clear refusal and leaves member pickers/messages unchanged',()=>{
  for(const scope of [undefined,'room','dm'] as const){
   for(const mime of ['text/csv','application/csv','application/vnd.ms-excel','text/plain','']){
    expect(()=>attachmentMetadata('trades.csv',mime,100,scope,false)).toThrow(CSV_ADMIN_ONLY_ERROR);
   }
  }
  expect(attachmentAccept('dm',false)).toBe('.pdf,.jpg,.jpeg,.png,.gif,.wav,.html,.htm');
  expect(attachmentAccept('room',false)).toBe('.pdf,.jpg,.jpeg,.png,.gif,.wav');
  expect(attachmentAccept('dm',true)).toBe('.pdf,.jpg,.jpeg,.png,.gif,.wav,.html,.htm,.csv');
  expect(attachmentAccept('room',true)).toBe('.pdf,.jpg,.jpeg,.png,.gif,.wav,.csv');
 });
 it('refuses non-CSV names and mismatched browser types even for admins',()=>{
  for(const [name,mime] of [['notes.txt','text/plain'],['report.pdf','text/csv'],['data.csv.exe','text/csv'],['trades.csv','image/png'],['trades.csv','application/pdf'],['trades.csv','application/x-msdownload']]){
   expect(()=>attachmentMetadata(name,mime,100,'dm',true)).toThrow();
   expect(()=>attachmentMetadata(name,mime,100,'room',true)).toThrow();
  }
 });
 it('accepts UTF-8 (with or without BOM) and UTF-16 with BOM for CSV bytes',()=>{
  const text=(s:string)=>new TextEncoder().encode(s);
  expect(attachmentSignature(text('symbol,price\r\nAAPL,195.20\n'),'text/csv')).toBe(true);
  expect(attachmentSignature(new Uint8Array([0xef,0xbb,0xbf,...text('symbol,note\nMSFT,"Héllo 📈"\t')]),'text/csv')).toBe(true);
  expect(attachmentSignature(utf16('symbol,price\r\nAAPL,195.20',true),'text/csv')).toBe(true);
  expect(attachmentSignature(utf16('symbol,price\nAAPL,195.20',false),'text/csv')).toBe(true);
  expect(looksLikeCsvFile(text('a,b\n1,2'))).toBe(true);
 });
 it('refuses binary, NUL, invalid UTF-8, odd/empty/control UTF-16 and empty files posing as CSV',()=>{
  const text=(s:string)=>new TextEncoder().encode(s);
  expect(attachmentSignature(text('a,b\u0000c'),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([77,90,144,0,3]),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([137,80,78,71,13,10,26,10]),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([0x50,0x4b,0x03,0x04,0x14,0x00]),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([0x61,0xff,0xfe,0x62]),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([0xff,0xfe]),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([0xff,0xfe,0x41]),'text/csv')).toBe(false);
  expect(attachmentSignature(utf16('a\u0000b',true),'text/csv')).toBe(false);
  expect(attachmentSignature(utf16('a\u0007b',false),'text/csv')).toBe(false);
  expect(attachmentSignature(new Uint8Array([]),'text/csv')).toBe(false);
 });
});
