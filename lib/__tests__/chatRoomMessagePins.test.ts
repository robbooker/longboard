import {expect,it} from 'vitest';
import {projectRoomMessagePins,ROOM_MESSAGE_PIN_BYTES} from '../chatRoomMessagePins';
const row=(n=1)=>({messageId:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,replyToId:null,memberId:null,authorLabel:'Name',preview:'Message',pinnedAt:'2026-10-02T10:00:00Z',createdAt:'2026-09-01T10:00:00Z'});
it('projects only bounded canonical fields and gates the explicit mutation capability',()=>{expect(projectRoomMessagePins({pins:[{...row(),email:'private',body:'private'}],canManagePins:true},false)).toEqual({pins:[row()],canManagePins:false});});
it('retains all ten IDs within the actual UTF8 budget for escaped and multibyte text',()=>{for(const text of ['\u0000'.repeat(1000),'🧑🏽‍💻'.repeat(1000)]){const result=projectRoomMessagePins({pins:Array.from({length:12},(_,n)=>({...row(n+1),authorLabel:text,preview:text})),canManagePins:true},true);expect(result.pins).toHaveLength(10);expect(new TextEncoder().encode(JSON.stringify(result)).byteLength).toBeLessThanOrEqual(ROOM_MESSAGE_PIN_BYTES);expect(result.pins[9].messageId).toBe(row(10).messageId);}});
it('ignores malformed and duplicate IDs and never accepts unbounded dates or caller properties',()=>{expect(projectRoomMessagePins({pins:[row(),row(),{...row(2),messageId:'bad'}]},true).pins).toEqual([row()]);expect(projectRoomMessagePins(null,true)).toEqual({pins:[],canManagePins:false});});
it('F pins retain only the public agent fields',()=>{
 const agent={id:row().messageId,name:'Robin',owner:'Bob',kind:'personal'};
 expect(projectRoomMessagePins({pins:[{...row(),agent:{...agent,secret:true}}]},false).pins[0]).toEqual({...row(),agent});
});
it("distinguishes short literal openers from a capped pin", () => {
  const { pins } = projectRoomMessagePins({ pins: [
    { ...row(), preview: "**Not advice" }, { ...row(2), preview: "**" + "a".repeat(300) },
  ] }, false);
  expect(pins[0].clipped).toBeUndefined();
  expect(pins[1].clipped).toBe(true);
});
