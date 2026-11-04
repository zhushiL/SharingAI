"""Track open browser connections without relying on background-tab timers."""

import asyncio
import time
from collections.abc import Callable


class BrowserLifetime:
    def __init__(self, grace: float = 5, clock: Callable[[], float] = time.monotonic):
        self.grace = grace
        self.clock = clock
        self.connections = 0
        self.deadline: float | None = None

    def connected(self):
        self.connections += 1
        self.deadline = None

    def disconnected(self):
        self.connections -= 1
        if self.connections == 0:
            self.deadline = self.clock() + self.grace

    def should_stop(self) -> bool:
        return self.deadline is not None and self.clock() >= self.deadline

    async def watch(self, shutdown: Callable[[], None]):
        # No deadline until the first browser has connected (also supports --no-browser).
        while True:
            await asyncio.sleep(0.25)
            if self.should_stop():
                shutdown()
                return
