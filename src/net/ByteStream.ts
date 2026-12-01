// The gateway's WebSocket seen as a stream of bytes: `readExactly(n)` resolves once n bytes have
// arrived, in the order the reads were asked for. Messages may split or join packets anywhere.

export interface ByteStream {
  send(bytes: Uint8Array): void;
  readExactly(length: number): Promise<Uint8Array>;
  close(): void;
}

/** Bytes received but not read yet: one buffer, compacted as reads take from its front. */
export class ByteQueue {
  #buffer = new Uint8Array(0);
  #start = 0;
  #end = 0;

  get length(): number { return this.#end - this.#start; }

  push(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    const pending = this.length;
    if (this.#end + bytes.byteLength > this.#buffer.byteLength) {
      // Move what is left to the front; grow only when that is not enough.
      const capacity = Math.max(this.#buffer.byteLength, pending + bytes.byteLength);
      const target = capacity === this.#buffer.byteLength ? this.#buffer : new Uint8Array(Math.max(capacity, 2 * this.#buffer.byteLength));
      target.set(this.#buffer.subarray(this.#start, this.#end), 0);
      this.#buffer = target;
      this.#start = 0;
      this.#end = pending;
    }
    this.#buffer.set(bytes, this.#end);
    this.#end += bytes.byteLength;
  }

  read(length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 0 || length > this.length) {
      throw new RangeError(`ByteQueue needs ${length} bytes but has ${this.length}`);
    }
    const bytes = this.#buffer.slice(this.#start, this.#start + length);
    this.#start += length;
    if (this.#start === this.#end) this.#start = this.#end = 0;
    return bytes;
  }
}

/** The socket closed under a read; `reason` is what the gateway said (for example "authserver unreachable"). */
export class TransportClosedError extends Error {
  override name = "TransportClosedError";
  readonly code: number;
  readonly reason: string;

  constructor(code: number, reason: string) {
    super(reason ? `Connection closed (${code}, ${reason})` : `Connection closed (${code})`);
    this.code = code;
    this.reason = reason;
  }
}

/** The socket never opened. */
export class TransportConnectError extends Error {
  override name = "TransportConnectError";
  readonly url: string;

  constructor(url: string) {
    super(`Cannot connect to ${url}`);
    this.url = url;
  }
}

interface PendingRead { length: number; done: (bytes: Uint8Array) => void; failed: (error: Error) => void }

export class WebSocketByteStream implements ByteStream {
  readonly #socket: WebSocket;
  readonly #received = new ByteQueue();
  readonly #reads: PendingRead[] = [];
  #closed: Error | undefined;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", ({ data }) => {
      if (!(data instanceof ArrayBuffer)) return this.#end(new Error("The gateway sent a non-binary message"));
      this.#received.push(new Uint8Array(data));
      this.#serve();
    });
    // An `error` event is always followed by `close`, and only `close` has the code and the reason.
    socket.addEventListener("close", ({ code, reason }) => this.#end(new TransportClosedError(code, reason)));
  }

  /** Opens `url`; `create` lets Node callers (tests) set headers, the browser keeps the default. */
  static connect(url: string, create: (url: string) => WebSocket = (target) => new WebSocket(target)): Promise<WebSocketByteStream> {
    const socket = create(url);
    const stream = new WebSocketByteStream(socket);
    return new Promise((resolve, reject) => {
      const opened = () => { socket.removeEventListener("close", refused); resolve(stream); };
      const refused = () => { socket.removeEventListener("open", opened); reject(new TransportConnectError(url)); };
      socket.addEventListener("open", opened, { once: true });
      socket.addEventListener("close", refused, { once: true });
    });
  }

  send(bytes: Uint8Array): void {
    if (this.#socket.readyState !== WebSocket.OPEN) throw new Error("The connection is not open");
    this.#socket.send(bytes);
  }

  readExactly(length: number): Promise<Uint8Array> {
    if (!Number.isInteger(length) || length < 0) return Promise.reject(new RangeError("Invalid read length"));
    if (this.#reads.length === 0 && this.#received.length >= length) return Promise.resolve(this.#received.read(length));
    if (this.#closed) return Promise.reject(this.#closed);
    return new Promise((done, failed) => { this.#reads.push({ length, done, failed }); });
  }

  close(): void {
    const state = this.#socket.readyState;
    if (state === WebSocket.CONNECTING || state === WebSocket.OPEN) this.#socket.close(1000);
  }

  /** Answers the waiting reads, oldest first, while enough bytes are there. */
  #serve(): void {
    for (let next = this.#reads[0]; next && this.#received.length >= next.length; next = this.#reads[0]) {
      this.#reads.shift();
      next.done(this.#received.read(next.length));
    }
  }

  /** The first failure ends the stream: every waiting and later read gets it. */
  #end(error: Error): void {
    if (this.#closed) return;
    this.#closed = error;
    for (const read of this.#reads.splice(0)) read.failed(error);
  }
}
