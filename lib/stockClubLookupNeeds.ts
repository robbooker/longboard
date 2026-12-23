// A public file of the Booker Stock Club area (scripts/area-walls/areas.json): what the club hands the
// gainers lookup. The lookup asks one thing of the club, which of today's club tickers still need
// facts or a borrow check, and it asks here, never in the club's server code directly. The function
// itself still lives in lib/stockClubServer.ts; its name, arguments and result are the promise.
// Keep this file to that one call.
export { clubLookupNeeds } from "@/lib/stockClubServer";
