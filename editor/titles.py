"""Build a local ASS track from plain text. No user strings in filter expressions."""
import textwrap

from .timeline import FPS, Cue

# Font, bold, background in BGR, title size
STYLES = {
    "sun": ("Arial", -1, "64DEFF", 66),
    "paper": ("Georgia", 0, "F5FAFF", 64),
    "mint": ("Arial", -1, "B3F997", 62),
}


def _time(ms):
    # Target the first visible frame (allow 0.5 ms for SRT rounding).
    # libass uses centiseconds, so round down after snapping to that frame.
    frame = (ms * FPS - FPS // 2 + 999) // 1000
    cs = frame * 100 // FPS
    return f"{cs // 360000}:{cs // 6000 % 60:02}:{cs // 100 % 60:02}.{cs % 100:02}"


def _plain(text):
    return text.replace("\\", "＼").replace("{", "｛").replace("}", "｝")


def _lines(text, width):
    lines = []
    for line in text.splitlines():
        lines.extend(textwrap.wrap(_plain(line), width, break_on_hyphens=False))
    return r"\N".join(lines)


def build_track(title: str, style: str, cues: list[Cue], title_seconds: int = 0) -> str:
    font, bold, color, size = STYLES[style]
    if len(title) > 25:
        size -= 12
    if style == "mint":
        title = title.upper()
    width = 10 if size > 55 else 12
    if all(len(word) <= width for word in title.split()):
        width = 19
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
ScaledBorderAndShadow: yes
WrapStyle: 0
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Head,{font},{size},&H00000000,&H00000000,&H00{color},&H00{color},{bold},0,0,0,100,100,0,0,3,14,0,8,55,55,146,1
Style: Sub,Arial,46,&H00000000,&H00000000,&H00FFFFFF,&H00FFFFFF,-1,0,0,0,100,100,0,0,3,9,0,2,54,54,236,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
"""
    until = _time(1000 * title_seconds) if title_seconds else "1:00:00.00"
    rows = [f"Dialogue: 0,0:00:00.00,{until},Head,,0,0,0,,{_lines(title, width)}"]
    for cue in cues:
        width = 15 if any(len(w) > 15 for w in cue.text.split()) else 26
        rows.append(f"Dialogue: 1,{_time(cue.start)},{_time(cue.end)},Sub,,0,0,0,,"
                    f"{_lines(cue.text, width)}")
    return header + "\n".join(rows) + "\n"
