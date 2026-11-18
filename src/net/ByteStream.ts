// A WebSocket as a byte stream with exact reads. Ported from the old project
// (src/transport/ByteQueue.ts and WebSocketByteStream.ts), without the synchronous read path.

export interface ByteStream {
  send(bytes: Uint8Array): void;
  readExactly(length: number): Promise<Uint8Array>;
  close(): void;
}

export class ByteQueue {
  readonly #chunks: Uint8Array[] = [];
  #headOffset = 0;
  #length = 0;

  get length(): number {
    return this.#length;
  }

  push(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    this.#chunks.push(bytes);
    this.#length += bytes.byteLength;
  }

  read(length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 0 || length > this.#length) {
      throw new RangeError(`ByteQueue needs ${length} bytes but has ${this.#length}`);
    }
    const output = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      const head = this.#chunks[0]!;
      const count = Math.min(head.byteLength - this.#headOffset, length - written);
      output.set(head.subarray(this.#headOffset, this.#headOffset + count), written);
      written += count;
      this.#headOffset += count;
      if (this.#headOffset === head.byteLength) {
        this.#chunks.shift();
        this.#headOffset = 0;
      }
    }
    this.#length -= length;
    return output;
  }
}

/** The socket closed under a read; `reason` is what the gateway said (for example "authserver unreachable"). */
export class TransportClosedError extends Error {
  readonly code: number;
  readonly reason: string;

  constructor(code: number, reason: string) {
    super(`Connection closed (${code}${reason ? `, ${reason}` : ""})`);
    this.name = "TransportClosedError";
    this.code = code;
    this.reason = reason;
  }
}

export class TransportConnectError extends Error {
  readonly url: string;

  constructor(url: string) {
    super(`Cannot connect to ${url}`);
    this.name = "TransportConnectError";
    this.url = url;
  }
}

interface Waiter {
  readonly length: number;
  resolve(bytes: Uint8Array): void;
  reject(error: Error): void;
}

export class WebSocketByteStream implements ByteStream {
  readonly #socket: WebSocket;
  readonly #queue = new ByteQueue();
  readonly #waiters: Waiter[] = [];
  #failure: Error | undefined;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      if (!(event.data instanceof ArrayBuffer)) {
        this.#fail(new Error("The gateway sent a non-binary message"));
        return;
      }
      this.#queue.push(new Uint8Array(event.data));
      this.#drain();
    });
    // Every `error` is followed by a `close`, and only the close carries the code and the reason.
    socket.addEventListener("close", (event) => this.#fail(new TransportClosedError(event.code, event.reason)));
  }

  /** `create` is for Node callers that need to set headers (tests); the browser uses the default. */
  static connect(url: string, create: (url: string) => WebSocket = (target) => new WebSocket(target)): Promise<WebSocketByteStream> {
    const socket = create(url);
    const stream = new WebSocketByteStream(socket);
    return new Promise((resolve, reject) => {
      socket.addEventListener("open", () => resolve(stream), { once: true });
      socket.addEventListener("close", () => reject(new TransportConnectError(url)), { once: true });
    });
  }

  send(bytes: Uint8Array): void {
    if (this.#socket.readyState !== WebSocket.OPEN) throw new Error("The connection is not open");
    this.#socket.send(bytes);
  }

  readExactly(length: number): Promise<Uint8Array> {
    if (!Number.isInteger(length) || length < 0) return Promise.reject(new RangeError("Invalid read length"));
    if (this.#waiters.length === 0 && this.#queue.length >= length) return Promise.resolve(this.#queue.read(length));
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise((resolve, reject) => this.#waiters.push({ length, resolve, reject }));
  }

  close(): void {
    if (this.#socket.readyState === WebSocket.OPEN || this.#socket.readyState === WebSocket.CONNECTING) {
      this.#socket.close(1000);
    }
  }

  #drain(): void {
    while (this.#waiters[0] && this.#queue.length >= this.#waiters[0].length) {
      const waiter = this.#waiters.shift()!;
      waiter.resolve(this.#queue.read(waiter.length));
    }
  }

  #fail(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
  }
}
