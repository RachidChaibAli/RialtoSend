from backend.limits import TokenBucket


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_bucket_allows_the_burst_then_refuses():
    clock = FakeClock()
    bucket = TokenBucket(rate=1.0, burst=3, clock=clock)
    assert [bucket.try_take() for _ in range(4)] == [True, True, True, False]


def test_bucket_refills_at_the_rate():
    clock = FakeClock()
    bucket = TokenBucket(rate=2.0, burst=2, clock=clock)
    assert bucket.try_take() and bucket.try_take()
    assert not bucket.try_take()
    clock.now = 0.5
    assert bucket.try_take()
    assert not bucket.try_take()


def test_bucket_never_exceeds_the_burst():
    clock = FakeClock()
    bucket = TokenBucket(rate=10.0, burst=2, clock=clock)
    clock.now = 100.0
    assert [bucket.try_take() for _ in range(3)] == [True, True, False]


def test_refused_take_consumes_nothing():
    clock = FakeClock()
    bucket = TokenBucket(rate=1.0, burst=1, clock=clock)
    assert bucket.try_take()
    for _ in range(5):
        assert not bucket.try_take()
    clock.now = 1.0
    assert bucket.try_take()
