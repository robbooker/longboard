// The Free Willy indicator (TradingView Pine Script v6), exactly as Rob gave it on Dec 18 (willy.pine).
// Members get it from /api/chat/free-willy (the club apps rule, lib/clubApps.ts); nothing in the
// browser imports this file. Kept as a template literal: the code has no backticks, backslashes or ${.
export const FREE_WILLY_CODE = `//@version=6
// ─────────────────────────────────────────────────────────────────────────────
// Willy · Rob Booker
// A Williams %R built for fast gainers on extended-hours intraday charts.
//
// Same scale as Williams %R: 0 is the top of the range, -100 is the bottom.
// Think of the pane as water:
//   above the SURFACE (-20)  = Willy is breaching (price pinned at the highs)
//   below the FLOOR   (-80)  = Willy is deep     (price pinned at the lows)
//
// Three Willys:
//   Willy        where the close sits in the range of the last N bars
//   Day Willy    where the close sits in TODAY's whole range, from the first
//                pre-market bar. 0 = at the high of day.
//   Month Willy  where the latest price sits in this month's range (the same
//                high and low the Ghost Pivot is made from). Shown in the panel.
//
// Three signals:
//   FREE WILLY   Willy was on the floor and clears the surface within a few
//                bars. A thrust off the lows. Tagged "A" when price touched or
//                went under the 200 SMA on the way down (a Class A done dip).
//   SPLASH       Willy held above the surface for several bars, then fell back
//                under it. The push at the highs is over for now.
//   BIG SPLASH   A Splash where volume ran far above normal during the breach.
//                Heavy volume at the highs, then no follow-through.
//
// The panel also shows volume against its average and which side of the
// Current Monthly Pivot price is on.
//
// CMP   = last month's (H + L + C) / 3, including pre-market and after-hours.
// Ghost = next month's pivot if today were the first day of next month:
//         this month-to-date (H + L + latest price) / 3, extended hours included.
//
// Use an intraday chart with extended hours switched on.
// Education only. Not a trade recommendation. In a two-year test on gainers the
// signals alone did not predict direction: read them as context, not as entries.
// ─────────────────────────────────────────────────────────────────────────────
indicator("Willy · Rob Booker", shorttitle = "Willy", overlay = false, precision = 1)

// ── Inputs ───────────────────────────────────────────────────────────────────
grpW = "Willy"
len     = input.int(21, "Willy length (bars)", minval = 2, group = grpW)
surface = input.float(-20.0, "Surface", minval = -49, maxval = -1, step = 1, group = grpW, tooltip = "Above this line Willy is breaching: price is pinned near the top of its recent range.")
floor   = input.float(-80.0, "Floor", minval = -99, maxval = -51, step = 1, group = grpW, tooltip = "Below this line Willy is deep: price is pinned near the bottom of its recent range.")
showDay   = input.bool(true, "Plot Day Willy (position in today's range)", group = grpW)
showMonth = input.bool(false, "Plot Month Willy (position in this month's range)", group = grpW)

grpS = "Signals"
jumpBars  = input.int(12, "Free Willy: bars allowed from the floor to the surface", minval = 1, group = grpS)
pinBars   = input.int(5, "Splash: bars Willy must hold above the surface first", minval = 1, group = grpS)
rvolLen   = input.int(50, "Average volume length (bars)", minval = 5, group = grpS)
bigVol    = input.float(3.0, "Big Splash: volume at least (x average) during the breach", minval = 1, step = 0.5, group = grpS)
smaLen    = input.int(200, "Slow SMA length (for the Class A tag)", minval = 1, group = grpS)
closeOnly = input.bool(true, "Signals only on closed candles", group = grpS)

grpV = "Display"
showOnPrice = input.bool(true, "Also mark signals on the price chart", group = grpV)
showHeavy   = input.bool(true, "Shade heavy volume while breaching", group = grpV)
showTable   = input.bool(true, "Show status panel", group = grpV)

// ── Colours ──────────────────────────────────────────────────────────────────
cBreach = #19B5C8
cSwim   = #8A93A6
cDeep   = #E0527A
cDay    = #F5A623
cMonth  = #9C6ADE
cFree   = #19B5C8
cSplash = #E0527A

// ── Willy ────────────────────────────────────────────────────────────────────
hh  = ta.highest(high, len)
ll  = ta.lowest(low, len)
rng = hh - ll
willy = rng > 0 ? -100 * (hh - close) / rng : na

above   = willy >= surface
atFloor = willy <= floor

// ── Day Willy: today's range from the first bar of the day ───────────────────
newDay = timeframe.change("D")
var float dayH = na
var float dayL = na
if newDay or na(dayH)
    dayH := high
    dayL := low
else
    dayH := math.max(dayH, high)
    dayL := math.min(dayL, low)
dayWilly = timeframe.isintraday and dayH > dayL ? -100 * (dayH - close) / (dayH - dayL) : na

// ── Monthly pivots from extended-hours data ──────────────────────────────────
// Built from 60-minute extended-session bars so pre-market and after-hours
// highs, lows and the true last print of the month are included.
tickExt = ticker.modify(syminfo.tickerid, session.extended)

f_monthly() =>
    var float curH  = na
    var float curL  = na
    var float prvH  = na
    var float prvL  = na
    var float prvC  = na
    var float lastC = na
    if timeframe.change("M")
        prvH := curH
        prvL := curL
        prvC := lastC
        curH := high
        curL := low
    else
        curH := na(curH) ? high : math.max(curH, high)
        curL := na(curL) ? low : math.min(curL, low)
    lastC := close
    piv = (prvH + prvL + prvC) / 3
    mKey = year(time) * 12 + month(time)
    [piv, curH[1], curL[1], mKey[1]]

[cmp, mtdH_done, mtdL_done, doneKey] = request.security(tickExt, "60", f_monthly(), lookahead = barmerge.lookahead_on)

// Fill in the current, still-forming hour from the chart's own bars
var float hrH = na
var float hrL = na
if timeframe.change("60") or na(hrH)
    hrH := high
    hrL := low
else
    hrH := math.max(hrH, high)
    hrL := math.min(hrL, low)

curKey  = year(time) * 12 + month(time)
sameMon = doneKey == curKey and not na(mtdH_done)
monH    = sameMon ? math.max(mtdH_done, hrH) : hrH
monL    = sameMon ? math.min(mtdL_done, hrL) : hrL
ghost   = (monH + monL + close) / 3
monthWilly = monH > monL ? -100 * (monH - close) / (monH - monL) : na

// ── Volume against its average ───────────────────────────────────────────────
volAvg = ta.sma(volume, rvolLen)
rvol   = volAvg > 0 ? volume / volAvg : na

// ── Signals ──────────────────────────────────────────────────────────────────
sma200 = ta.sma(close, smaLen)
ok     = not closeOnly or barstate.isconfirmed

// Splash: count the bars above the surface and the heaviest volume seen there
var int   pinCount = 0
var float peakRvol = 0.0
int   pinPrev  = pinCount
float peakPrev = peakRvol
if above
    pinCount += 1
    peakRvol := math.max(peakRvol, nz(rvol))
else
    pinCount := 0
    peakRvol := 0.0

splashAny = ok and not na(willy) and not above and pinPrev >= pinBars
bigSplash = splashAny and peakPrev >= bigVol
splash    = splashAny and not bigSplash

// Free Willy: from the floor to above the surface inside the allowed bars
sinceFloor = ta.barssince(atFloor)
sinceTouch = ta.barssince(low <= sma200)
crossUp    = ta.crossover(willy, surface)
freeAny    = ok and crossUp and sinceFloor <= jumpBars
freeA      = freeAny and sinceTouch <= sinceFloor + jumpBars
freeB      = freeAny and not freeA

heavy = showHeavy and above and rvol >= bigVol

// ── Plots ────────────────────────────────────────────────────────────────────
hTop   = hline(0, "Top", color.new(cSwim, 70), hline.style_solid)
hSurf  = hline(surface, "Surface", color.new(cBreach, 30), hline.style_dashed)
hMid   = hline(-50, "Middle", color.new(cSwim, 60), hline.style_dotted)
hFloor = hline(floor, "Floor", color.new(cDeep, 30), hline.style_dashed)
hBot   = hline(-100, "Bottom", color.new(cSwim, 70), hline.style_solid)
fill(hTop, hSurf, color.new(cBreach, 90), "Above the surface")
fill(hFloor, hBot, color.new(cDeep, 90), "Below the floor")

bgcolor(heavy ? color.new(cDay, 80) : na, title = "Heavy volume while breaching")

plot(showMonth ? monthWilly : na, "Month Willy", color.new(cMonth, 20), 1)
plot(showDay ? dayWilly : na, "Day Willy", color.new(cDay, 20), 1)
plot(willy, "Willy", above ? cBreach : atFloor ? cDeep : cSwim, 2)

// Marks in the Willy pane
plotshape(freeA, "Free Willy (Class A)", shape.triangleup, location.bottom, cFree, text = "FREE A", textcolor = cFree, size = size.small)
plotshape(freeB, "Free Willy", shape.triangleup, location.bottom, cFree, text = "FREE", textcolor = cFree, size = size.tiny)
plotshape(splash, "Splash", shape.triangledown, location.top, cSplash, text = "SPLASH", textcolor = cSplash, size = size.tiny)
plotshape(bigSplash, "Big Splash", shape.triangledown, location.top, cSplash, text = "BIG SPLASH", textcolor = cSplash, size = size.small)

// The same marks on the price chart
plotshape(showOnPrice and freeA, "Free Willy (Class A) on price", shape.labelup, location.belowbar, cFree, text = "FREE A", textcolor = color.white, size = size.small, force_overlay = true)
plotshape(showOnPrice and freeB, "Free Willy on price", shape.labelup, location.belowbar, color.new(cFree, 25), text = "FREE", textcolor = color.white, size = size.tiny, force_overlay = true)
plotshape(showOnPrice and splash, "Splash on price", shape.labeldown, location.abovebar, color.new(cSplash, 25), text = "SPLASH", textcolor = color.white, size = size.tiny, force_overlay = true)
plotshape(showOnPrice and bigSplash, "Big Splash on price", shape.labeldown, location.abovebar, cSplash, text = "BIG SPLASH", textcolor = color.white, size = size.small, force_overlay = true)

// ── Status panel ─────────────────────────────────────────────────────────────
f_num(float v) =>
    na(v) ? "n/a" : str.tostring(v, "#0")

var table panel = table.new(position.top_right, 2, 6, bgcolor = color.new(#1E222D, 10), border_width = 1)

if showTable and barstate.islast
    stateTxt = na(willy) ? "n/a" : above ? "Breaching" : atFloor ? "Deep" : "Swimming"
    stateCol = above ? cBreach : atFloor ? cDeep : color.white
    volTxt   = na(rvol) ? "n/a" : str.tostring(rvol, "#0.0") + "x"
    volCol   = rvol >= bigVol ? cDay : color.white
    cmpTxt   = na(cmp) ? "n/a" : (close < cmp ? "Under " : "Over ") + str.tostring(cmp, format.mintick)
    cmpCol   = na(cmp) ? color.gray : close < cmp ? cDeep : cBreach
    table.cell(panel, 0, 0, "Willy", text_color = color.white, text_size = size.small)
    table.cell(panel, 1, 0, f_num(willy) + "  " + stateTxt, text_color = stateCol, text_size = size.small)
    table.cell(panel, 0, 1, "Day Willy", text_color = color.gray, text_size = size.small)
    table.cell(panel, 1, 1, f_num(dayWilly), text_color = cDay, text_size = size.small)
    table.cell(panel, 0, 2, "Month Willy", text_color = color.gray, text_size = size.small)
    table.cell(panel, 1, 2, f_num(monthWilly), text_color = cMonth, text_size = size.small)
    table.cell(panel, 0, 3, "Volume", text_color = color.gray, text_size = size.small)
    table.cell(panel, 1, 3, volTxt, text_color = volCol, text_size = size.small)
    table.cell(panel, 0, 4, "CMP", text_color = color.gray, text_size = size.small)
    table.cell(panel, 1, 4, cmpTxt, text_color = cmpCol, text_size = size.small)
    table.cell(panel, 0, 5, "Ghost", text_color = color.gray, text_size = size.small)
    table.cell(panel, 1, 5, na(ghost) ? "n/a" : str.tostring(ghost, format.mintick), text_color = color.white, text_size = size.small)

// ── Alerts ───────────────────────────────────────────────────────────────────
alertcondition(freeA, "Willy: Free Willy (Class A)", "{{ticker}} Free Willy after a 200 SMA touch: Willy went from the floor to above the surface")
alertcondition(freeAny, "Willy: Free Willy (any)", "{{ticker}} Free Willy: Willy went from the floor to above the surface")
alertcondition(splash, "Willy: Splash", "{{ticker}} Splash: Willy fell back under the surface after holding above it")
alertcondition(bigSplash, "Willy: Big Splash", "{{ticker}} Big Splash: Willy fell back under the surface after a heavy-volume breach")
`;
