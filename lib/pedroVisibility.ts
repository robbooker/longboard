const HIDDEN_PATHS=['/design-vote','/login','/thanks','/invite','/charts','/alert','/chat','/command2/chat','/reader','/webinar','/tv'];
export function isPedroHiddenPath(pathname:string){
 return HIDDEN_PATHS.some(path=>pathname===path||pathname.startsWith(`${path}/`));
}
