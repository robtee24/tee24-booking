# Draws a second stand-in for GSPro's end-of-round scorecard, for the card bench: the screen as
# a bay really sent it on 27 Dec 2026 (lib/league/bay-read-2026-12-27.fixture.ts, 1920 x 1200).
#
# make-card.py copies the bay photo of 23 Dec. The real read of 27 Dec shows a card that differs
# from that photo: labels in capitals, the label column 40 px inside the card, something drawn
# left of each player's name, a statistics panel right beside the card, and a 40 px round mark on
# one score. Everything the read gave a place for sits at that place here: the four labels, the
# hole columns (60 px apart from x 480), the two player rows (52 px apart), the panel's captions
# and large numbers, the settings footer. What the read could not say is how a score that is not
# a par is marked, so that is drawn three ways (STYLE). It is still not a GSPro screenshot.
#
#   python3 make-bay-card.py WIDTH FONT-FAMILY STYLE OUT.html [3]  (prints "WIDTH HEIGHT")
#     STYLE: disc = a birdie in a filled circle; a bogey and worse fill the whole cell (as in the photo)
#            ring = outlines only: circle (two for an eagle), square (two for a double bogey)
#            box  = filled circle, filled square, each smaller than the cell
#   then a picture of the page at exactly that size, e.g. with Chrome:
#     chrome --headless=new --hide-scrollbars --force-device-scale-factor=1 \
#            --window-size=WIDTH,HEIGHT --screenshot=cards/NAME.png file:///.../OUT.html
#
# Players: SAM 38 + 37 = 75 (an eagle on 1, a birdie on 11) and ROGER 49 + 44 = 93, the totals of
# the real card. With a last argument 3 (the bay3-* pictures) JEN is on the card too, 60 + 55 =
# 115, with a 10, an 11 and a hole in one: two-digit scores and a 1 inside the marks. A file cards/NAME.forget holds a pattern (here the line with SAM in it); run.ps1 has the reader forget the lines
# of the full pass that match it, which is how a name the engine did not read is stood in for.
import sys
W = int(sys.argv[1]); FONT = sys.argv[2]; STYLE = sys.argv[3]; OUT = sys.argv[4]; THREE = len(sys.argv) > 5
S = W / 1920
H = round(W * 1200 / 1920)
def px(v): return f"{v*S:.1f}px"
els = []
def box(x1, y1, x2, y2, bg, extra=""):
    els.append(f'<div style="left:{px(x1)};top:{px(y1)};width:{px(x2-x1)};height:{px(y2-y1)};background:{bg};{extra}"></div>')
def text(t, x, y, size, color, weight=700, align="center"):
    tr = "translate(-50%,-50%)" if align == "center" else "translate(0,-50%)"
    els.append(f'<span style="left:{px(x)};top:{px(y)};font-size:{px(size)};color:{color};font-weight:{weight};transform:{tr}">{t}</span>')
def shape(cx, cy, d, fill, line, round_):
    r = "border-radius:50%;" if round_ else ""
    b = f"border:{px(2)} solid {line};box-sizing:border-box;" if line else ""
    box(cx - d / 2, cy - d / 2, cx + d / 2, cy + d / 2, fill or "transparent", r + b)

NAVY, NAVY2, OUTB, INB, WHITE, BLUE, BLACK, RED, INK = "#1a2b52", "#14224a", "#1f4391", "#2f4f8a", "#f7f7f5", "#6f9be6", "#0b0f1a", "#c9504a", "#2b2b2b"
LEFT, RIGHT = 176, 1770
COLS = [480.5 + 60 * i for i in range(9)] + [1080.5 + 60 * i for i in range(9)]
OUTX, INX, TOTX, PARX = 1020.5, 1620, 1680, 1740
ROWS = {"HOLE": 311, "PAR": 363, "INDEX": 413, "DISTANCE": 465.5}

# scene and the game's own furniture
box(0, 0, 1920, 1200, "linear-gradient(#6b6f73,#3c4043)")
text("0 MPH", 883, 25, 17, "#fff", 400); text("IDRA", 1218, 51, 13, "#fff", 700)
text("A.L. Gustin Golf Course", 1589, 46, 19, "#fff", 700, "left")
text("PAR 4", 1607, 82, 13, "#dfe6f5", 400, "left"); text("358 YDS", 1711, 82, 13, "#dfe6f5", 400, "left")
box(30, 64, 300, 132, "#1b2a4d"); text("Shot 4", 47, 82, 13, "#dfe6f5", 400, "left"); text("Roger", 46, 124, 17, "#fff", 700, "left")
box(30, 840, 140, 1070, "#1b2a4d")
for t, y in [("SHOT", 863), ("OPTIONS", 885), ("Driver", 925), ("CLUB", 966), ("HAND", 1047)]: text(t, 85, y, 13, "#fff", 700)
text("Not Ready", 961, 1052, 26, "#fff", 700)

# the panel right beside the card: captions and large numbers at the height of the table's rows
box(1776, 196, 1900, 890, "#14224a")
for t, y in [("TOTAL LENGTH", 233), ("BALL SPEED", 309), ("PEAK HEIGHT", 385), ("BACK SPIN", 461), ("CLUB SPEED", 537), ("SIDE SPIN", 613)]: text(t, 1830, y, 13, "#9fb4e0", 700)
for t, y in [("287", 268), ("156.2", 344), ("1149", 432), ("4.4", 508), ("98.1", 570), ("312", 660)]: text(t, 1831, y, 34, "#fff", 800)

# the card
box(LEFT, 196, RIGHT, 890, "#f4f3f6")
box(LEFT, 196, RIGHT, 285, "#2d5ab6")
text("A.L. GUSTIN GOLF COURSE", 220, 225, 30, "#fff", 800, "left"); text("BUILT BY: PHNTM2233", 222, 256, 15, "#fff", 700, "left")
text("SCORECARD", 937, 238, 30, "#fff", 800)
box(1200, 214, 1385, 262, "#1d2f6b", "border:1px solid #4da3ff;border-radius:6px;box-sizing:border-box"); text("PLAY AGAIN!", 1292, 238, 20, "#fff", 700)
box(1455, 214, 1628, 262, "#1d2f6b", "border:1px solid #4da3ff;border-radius:6px;box-sizing:border-box"); text("STATISTICS", 1541, 238, 20, "#fff", 700)
box(LEFT, 285, RIGHT, 490, NAVY)
box(OUTX - 30, 285, OUTX + 30, 490, OUTB); box(INX - 30, 285, INX + 30, 490, INB); box(TOTX - 30, 285, TOTX + 30, 490, NAVY2)
def row(label, front, out, back, inn, tot=None):
    y = ROWS[label]
    text(label, 225, y, 19.5, "#fff", 700, "left")
    for v, x in zip(list(front) + list(back), COLS): text(v, x, y, 19.5, "#fff", 700)
    if out is not None: text(out, OUTX, y, 19.5, "#fff", 700)
    if inn is not None: text(inn, INX, y, 19.5, "#fff", 700)
    if tot is not None: text(tot, TOTX, y, 19.5, "#fff", 700)
row("HOLE", range(1, 10), "OUT", range(10, 19), "IN")
row("PAR", [5,3,4,4,3,4,4,4,4], 35, [3,4,5,3,4,4,4,4,4], 35, 70)
row("INDEX", [9,17,1,7,11,3,15,5,13], None, [16,8,6,18,4,2,12,10,14], None)
row("DISTANCE", [459,154,341,357,171,365,279,339,326], 2791, [165,395,499,178,350,336,300,372,369], 2963, 5753)

par = [5,3,4,4,3,4,4,4,4,3,4,5,3,4,4,4,4,4]
PLAYERS = [("SAM", [3,4,4,5,3,5,5,5,4,3,3,6,3,4,5,4,5,4]), ("ROGER", [6,4,5,6,5,6,5,6,6,4,5,7,4,5,4,5,5,5])]
if THREE: PLAYERS.append(("JEN", [10,8,7,6,5,9,4,5,6,5,6,8,1,7,6,5,11,6]))
for n, (name, sc) in enumerate(PLAYERS):
    yc = 516 + 52 * n; y1, y2 = yc - 26, yc + 26
    box(LEFT, y1, RIGHT, y2, WHITE, "border-bottom:1px solid #d9d9d9;box-sizing:border-box")
    box(LEFT, y1, LEFT + 6, y2, ["#c0392b", "#2e8b57", "#7d3c98"][n])
    # what sits left of the name: a round badge with the player's number
    shape(204, yc, 26, ["#c0392b", "#2e8b57", "#7d3c98"][n], None, True); text(f"{n + 1}B", 204, yc, 13, "#fff", 800)
    text(name, 225, yc, 19, INK, 400, "left")
    els.append(f'<svg style="left:{px(414)};top:{px(yc - 11)};width:{px(22)};height:{px(22)}" viewBox="0 0 24 24" fill="none" stroke="#c9c9c9" stroke-width="2"><path d="M3 11 12 3l9 8v10H3z"/><path d="M9 21v-7h6v7"/></svg>')
    for i in range(18):
        x = COLS[i]; d = sc[i] - par[i]; fg, wt = INK, 400
        box(x - 30, y1, x + 30, y2, "transparent", "border-right:1px solid #d9d9d9;box-sizing:border-box")
        if STYLE == "disc":
            if d < 0: shape(x, yc, 40, RED, None, True); fg, wt = "#fff", 700
            elif d > 0: box(x - 30, y1, x + 30, y2, BLUE if d == 1 else BLACK); fg, wt = "#fff", 700
        elif STYLE == "ring":
            if d < 0:
                shape(x, yc, 40, None, RED, True)
                if d < -1: shape(x, yc, 32, None, RED, True)
            elif d > 0:
                shape(x, yc, 40, None, "#2f5fb8", False)
                if d > 1: shape(x, yc, 32, None, "#2f5fb8", False)
        else:
            if d < 0: shape(x, yc, 40, RED, None, True); fg, wt = "#fff", 700
            elif d > 0: shape(x, yc, 40, BLUE if d == 1 else BLACK, None, False); fg, wt = "#fff", 700
        text(sc[i], x, yc, 19, fg, wt)
    f9, b9 = sum(sc[:9]), sum(sc[9:]); tp = f9 + b9 - 70
    box(OUTX - 30, y1, OUTX + 30, y2, OUTB); text(f9, OUTX, yc, 19.5, "#fff", 700)
    box(INX - 30, y1, INX + 30, y2, INB); text(b9, INX, yc, 19.5, "#fff", 700)
    text(f9 + b9, TOTX, yc, 19.5, INK, 700)
    text(("+" if tp > 0 else "") + (str(tp) if tp else "E"), PARX, yc, 17, INK, 400)

# settings footer
box(LEFT, 896, RIGHT, 990, "#f1efe9"); box(LEFT, 896, RIGHT, 930, "#1d2f6b"); text("ROUND SETTINGS", 184, 918, 20, "#fff", 700, "left")
r1 = [("GAME TYPE: STROKE PLAY", 183), ("STIMP: 9", 433), ("TEES: YELLOW 5753YD", 683), ("PINS: THURSDAY", 934), ("GIMMES: 10", 1183), ("WIND: NO WIND", 1433)]
r2 = [("FAIRWAYS: HARD", 184), ("GREENS: NORMAL", 433), ("MULLIGANS: ON", 683), ("ELEVATION: COURSE (1000ft)", 934), ("DATE: 12/27/2026", 1183), ("PLAY MODE: FORCE REALISTIC", 1433)]
for t, x in r1: text(t, x, 949, 15, "#6b6b6b", 400, "left")
for t, x in r2: text(t, x, 977, 15, "#6b6b6b", 400, "left")
html = f"""<!doctype html><meta charset=utf-8><style>
html,body{{margin:0;width:{W}px;height:{H}px;overflow:hidden;background:#222}}
body{{position:relative;font-family:{FONT}}}
div,span,svg{{position:absolute}} span{{white-space:nowrap;line-height:1}}
</style>{''.join(els)}"""
open(OUT, "w").write(html)
print(W, H)
