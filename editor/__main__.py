"""File-in, JSON-out command line adapter. No web server is required."""
import argparse
import json
from dataclasses import asdict, replace
from pathlib import Path

from .media import inspect_media
from .render import Options, render
from .timeline import FPS, THRESHOLDS, EditError, PauseSettings
from .titles import STYLES


def arguments():
    parser = argparse.ArgumentParser(description="Такт · локальный монтаж вертикального видео")
    parser.add_argument("source", type=Path, help="Исходник MP4, MOV, MKV или WebM")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--analyze", action="store_true", help="Только план склеек")
    mode.add_argument("--output", type=Path, help="Новая папка для результата")
    parser.add_argument("--title", help="До 48 символов, обязателен при экспорте")
    parser.add_argument("--style", choices=STYLES, default="sun")
    parser.add_argument("--title-seconds", type=int, choices=[0, 3], default=0,
                        help="0 — весь ролик, 3 — первые три секунды")
    parser.add_argument("--srt", type=Path, help="Исходные субтитры в UTF-8")
    parser.add_argument("--layout", choices=["crop", "fit"], default="crop")
    parser.add_argument("--position", type=int, default=50, help="Положение кадра, 0–100")
    parser.add_argument("--threshold", type=int, choices=THRESHOLDS, default=-35)
    parser.add_argument("--min-ms", type=int, default=800, help="Минимальная пауза, 400–3000 мс")
    parser.add_argument("--pad-ms", type=int, default=200, help="Запас у речи, 100–500 мс")
    trim = parser.add_mutually_exclusive_group()
    trim.add_argument("--keep", type=int, action="append", default=[], metavar="N",
                      help="Оставить паузу номер N из плана. Можно повторять")
    trim.add_argument("--no-trim", action="store_true", help="Сохранить все паузы")
    args = parser.parse_args()
    if args.output and not args.title:
        parser.error("Для экспорта укажите --title.")
    return args


def run(args):
    settings = PauseSettings(args.min_ms, args.pad_ms, args.threshold)
    analysis = inspect_media(args.source)
    pauses = analysis.plan(settings).pauses
    keep = set(args.keep)
    if any(i < 1 or i > len(pauses) for i in keep):
        raise EditError("Проверьте номер паузы в выводе --analyze с теми же параметрами.")
    saved = tuple(p.id_ms for i, p in enumerate(pauses, 1) if args.no_trim or i in keep)
    settings = replace(settings, keep=saved)
    plan = analysis.plan(settings)
    report = {
        "fps": FPS, "source_frames": analysis.frames, "output_frames": plan.output_frames,
        "audio": analysis.has_audio, "ranges": plan.cuts,
        "pauses": [dict(index=i, **asdict(p)) for i, p in enumerate(plan.pauses, 1)],
    }
    if args.output:
        if args.srt and args.srt.stat().st_size > 131072:
            raise EditError("Нужен SRT до 128 КиБ.")
        srt = args.srt.read_text(encoding="utf-8") if args.srt else ""
        options = Options(args.title, style=args.style, srt=srt, trim=not args.no_trim,
                          layout=args.layout, position=args.position, title_seconds=args.title_seconds,
                          pauses=settings)
        result = render(args.source, args.output, options, analysis=analysis)
        report.update(video=str(result.video), cues=result.cue_count,
                      subtitles=str(result.subtitles) if result.subtitles else None)
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    try:
        run(arguments())
    except UnicodeDecodeError:
        raise SystemExit("Сохраните SRT в UTF-8.")
    except (OSError, EditError) as error:
        raise SystemExit(str(error))
    except KeyboardInterrupt:
        raise SystemExit("Обработка прервана.")
