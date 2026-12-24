"""Select a repeatable portion of a source registry for each six-hour crawl."""
import time


def rotating_window(items: list[str], size: int, slot: int | None = None) -> list[str]:
    if len(items) <= size:
        return items[:]
    period = int(time.time() // 21600) if slot is None else slot
    start = (period * size) % len(items)
    return (items + items)[start:start + size]
