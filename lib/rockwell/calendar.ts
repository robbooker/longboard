import {isUsMarketHoliday,isUsMarketEarlyClose,usMarketCalendarCovers} from "@/lib/marketCalendar";
const timeZone="America/New_York";
export const nyDay=(now:Date)=>now.toLocaleDateString("sv-SE",{timeZone});
const session=(day:string)=>![0,6].includes(new Date(day).getUTCDay())&&!isUsMarketHoliday(day);
/** A put cannot expire on such a day. */
export const marketClosed=(day:string)=>!session(day);
/** The last trading day of a closed day's week, when its options really expire. */
export function tradingDay(day:string){
  let at=day;
  while(!session(at)) at=new Date(Date.parse(at)-86400000).toISOString().slice(0,10);
  return at;
}
export function ended(day:string,now:Date){
  if(!usMarketCalendarCovers(day)||!session(day)) return false;
  const today=nyDay(now);
  return day<today || (day===today && Number(now.toLocaleTimeString("en-US",{timeZone,hour:"2-digit",hourCycle:"h23"})) >= (isUsMarketEarlyClose(day)?13:16));
}
export function calendar(now:Date){
  const today=nyDay(now);
  const expirations:string[]=[];
  const date=(offset:number)=>new Date(Date.parse(today)+offset*86400000).toISOString().slice(0,10);
  for(let i=(12-new Date(today).getUTCDay())%7;i<60;i+=7){
    let d=i;
    while(!session(date(d))) d--;
    if(d>=0 && usMarketCalendarCovers(date(d))) expirations.push(date(d));
  }
  return {today,weekday:now.toLocaleDateString("en-US",{timeZone,weekday:"long"}),expirations};
}
