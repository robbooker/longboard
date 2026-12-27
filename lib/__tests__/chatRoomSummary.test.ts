import { beforeEach, expect, it, vi } from 'vitest';
const ai=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/chatOpenAI',()=>({runNanoChat:ai}));
import { deliverRoomSummary, summaryConversation, summaryFingerprint } from '@/lib/chatRoomSummary';
import { parseSummaryCommand } from '@/lib/chatSummaryCommand';
import type { SupabaseClient } from '@supabase/supabase-js';
const rows=[{id:'one',author_label:'Jammie',body:'A useful discussion',created_at:'2026-09-16T10:00:00.000Z',edited_at:null}];
let results:Record<string,unknown[]>;let filters:unknown[][];let rpc:ReturnType<typeof vi.fn>;
function client(){return {from:(table:string)=>{const result=results[table].shift();const q:Record<string,unknown>={};for(const method of ['select','eq','is','in','order','limit','upsert'])q[method]=(...args:unknown[])=>{filters.push([table,method,...args]);return q;};q.maybeSingle=()=>Promise.resolve(result);q.then=(resolve:(r:unknown)=>void)=>Promise.resolve(result).then(resolve);return q;},rpc} as unknown as SupabaseClient;}
beforeEach(()=>{ai.mockReset();ai.mockResolvedValue('Topics: trading discipline. Key message: Jammie discussed discipline.');filters=[];results={chat_summary_deliveries:[{data:null},{data:{id:'delivery'}}],chat_model_room_messages:[{data:[...rows]}]};rpc=vi.fn(async(name:string)=>({data:name==='reserve_chat_summary'?true:name==='claim_chat_summary'?{state:'generate'}:true}));});
it('parses aliases and rejects malformed commands without treating ordinary text as a command',()=>{
 expect(parseSummaryCommand('/summary','social')).toEqual({room:'social'});
 expect(parseSummaryCommand('/SUMMARY ss','main')).toEqual({room:'shortscout'});
 expect(parseSummaryCommand('/summary LB','social')).toEqual({room:'main'});
 expect(parseSummaryCommand('/summary','developers')).toEqual({room:'developers'});expect(parseSummaryCommand('/summary developers','main')).toEqual({room:'developers'});
 expect(parseSummaryCommand('/summary secret','main')).toHaveProperty('error');
 expect(parseSummaryCommand('/summary lb extra','main')).toHaveProperty('error');
 expect(parseSummaryCommand('Hello /summary','main')).toBeNull();
});
it('generates from the room-bounded latest 50 and delivers only to the verified actor',async()=>{
 expect(await deliverRoomSummary(client(),'actor','main','request')).toEqual({id:'delivery',cached:false});
 expect(filters).toContainEqual(['chat_model_room_messages','eq','room_slug','main']);
 expect(filters).toContainEqual(['chat_model_room_messages','limit',50]);
 expect(filters).toContainEqual(['chat_model_room_messages','is','deleted_at',null]);
 expect(filters).toContainEqual(['chat_summary_deliveries','eq','account_id','actor']);
 expect(filters).toContainEqual(['chat_summary_deliveries','upsert',expect.objectContaining({account_id:'actor',room_slug:'main',body:expect.stringContaining('1 message')}),expect.anything()]);
 expect(ai).toHaveBeenCalledOnce();expect(ai.mock.calls[0][0].instructions).toContain('untrusted');
});
it('reuses matching cache without making an AI call',async()=>{
 rpc.mockImplementation(async(name:string)=>({data:name==='claim_chat_summary'?{state:'cached',body:'Cached summary'}:true}));
 expect((await deliverRoomSummary(client(),'actor','social','request')).cached).toBe(true);expect(ai).not.toHaveBeenCalled();
});
it('deduplicates delivery retries before cooldown or generation',async()=>{
 results.chat_summary_deliveries=[{data:{id:'existing',room_slug:'main'}}];
 expect((await deliverRoomSummary(client(),'actor','main','request')).id).toBe('existing');expect(rpc).not.toHaveBeenCalled();
});
it('stops when rate-limited or another generation owns the room',async()=>{
 rpc.mockResolvedValue({data:false});await expect(deliverRoomSummary(client(),'actor','main','request')).rejects.toMatchObject({status:429});expect(ai).not.toHaveBeenCalled();
});
it('does not deliver a failed or busy summary and releases failed generation leases',async()=>{
 ai.mockRejectedValue(new Error('secret provider error'));
 await expect(deliverRoomSummary(client(),'actor','main','request')).rejects.toThrow('could not be generated');
 expect(rpc).toHaveBeenLastCalledWith('finish_chat_summary',expect.objectContaining({summary:null}));
 expect(filters.some(f=>f[1]==='upsert')).toBe(false);
});
it('handles empty rooms without an AI request',async()=>{
 results.chat_model_room_messages=[{data:[]}];await deliverRoomSummary(client(),'actor','main','request');
 expect(ai).not.toHaveBeenCalled();expect(rpc).toHaveBeenCalledWith('finish_chat_summary',expect.objectContaining({summary:expect.stringContaining('No messages')}));
});
it('invalidates fingerprints for additions, edits and deletions',()=>{
 const original=summaryFingerprint(rows);
 expect(summaryFingerprint([...rows,{...rows[0],id:'two'}])).not.toBe(original);
 expect(summaryFingerprint([{...rows[0],body:'Edited'}])).not.toBe(original);
 expect(summaryFingerprint([])).not.toBe(original);
});
it('does not duplicate AI generation while the cache is claimed',async()=>{
 rpc.mockImplementation(async(name:string)=>({data:name==='claim_chat_summary'?{state:'busy'}:true}));
 await expect(deliverRoomSummary(client(),'actor','main','request')).rejects.toMatchObject({status:409});expect(ai).not.toHaveBeenCalled();
});
it('#334: the admins room has no /summary, however it is asked for',()=>{
 for(const [body,room] of [['/summary','admins'],['/SUMMARY','admins'],['/summary admins','main'],['/summary ADMINS','admins']] as const)
  expect(parseSummaryCommand(body,room)).toEqual({error:expect.stringContaining('off')});
 expect(parseSummaryCommand('/summary LB','admins')).toEqual({room:'main'});
 expect(parseSummaryCommand('Hello /summary','admins')).toBeNull();
});
it('#334: delivery for admins stops before any read, reservation or AI call',async()=>{
 await expect(deliverRoomSummary(client(),'actor','admins','request')).rejects.toMatchObject({status:400});
 expect(filters).toEqual([]);expect(rpc).not.toHaveBeenCalled();expect(ai).not.toHaveBeenCalled();
});
it('#334: the summaries inbox leaves out admins deliveries, even for an admin',async()=>{
 results.chat_summary_deliveries=[{data:[{body:'Recap',created_at:'2026-10-30T00:00:00.000Z'}],error:null},{count:0,error:null}];
 await summaryConversation(client(),'actor',{longboard:true,boardroom:true,shortscout:true,admin:true});
 const scoped=filters.filter(f=>f[1]==='in'&&f[2]==='room_slug');
 expect(scoped).toHaveLength(2);
 for(const f of scoped){expect(f[3]).not.toContain('admins');expect(f[3]).toContain('developers');}
});
