import {expect,it} from 'vitest';
import {isPedroHiddenPath} from '../pedroVisibility';
it('excludes chat/login routes and descendants without hiding similarly named routes',()=>{
 for(const path of ['/design-vote','/design-vote/rules','/chat','/chat/features','/chat/login','/login','/login/forgot','/thanks','/invite/a','/charts','/alert/a','/command2/chat','/reader/abc','/webinar','/webinar/register','/tv','/tv/e/jacob-little'])expect(isPedroHiddenPath(path)).toBe(true);
 for(const path of ['/','/scanner','/chatting','/alerts','/command2','/readers','/webinars','/tvs'])expect(isPedroHiddenPath(path)).toBe(false);
});
