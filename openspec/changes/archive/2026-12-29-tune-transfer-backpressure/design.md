# Design

## Receiver in-flight cap

`OpfsWriter.writeChunk` posts the write to the worker and then waited while more than 8 MB were unconfirmed. Every data channel message runs its own `handleIncomingChunk`, and a data channel cannot be paused, so the wait held back only the handler that hit it. Later chunks kept arriving and posting writes. The cap is removed instead of fixed: bounding receiver memory needs the sender to stop, which takes receiver-to-sender flow control (tracked in `docs/BACKLOG.md`).

Writes stay tracked in `inFlight`, so `complete()` still waits for every write and the first failure is reported by the next `writeChunk` or by `complete()`.

## Send low-water mark

With chunks of up to 64 KiB, a 64 KB low-water mark resumes the sender when about one chunk is left. Refilling to 512 KB takes several sequential `Blob` reads, so on a fast link the buffer can run empty in between. 256 KB keeps about four chunks queued while the sender refills. The high-water mark stays at 512 KB, well below the browser's send queue limit.
