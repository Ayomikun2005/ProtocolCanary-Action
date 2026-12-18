import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { consumeResponse, readResponseText } from "../../src/http-response";

interface MockResponse extends EventEmitter {
  headers: IncomingMessage["headers"];
  complete: boolean;
  destroy: ReturnType<typeof vi.fn>;
}

function response(headers: IncomingMessage["headers"] = {}, complete = true): MockResponse {
  return Object.assign(new EventEmitter(), {
    headers,
    complete,
    destroy: vi.fn(),
  });
}

describe("consumeResponse", () => {
  it("rejects an oversized Content-Length before processing data", async () => {
    const incoming = response({ "content-length": "3" });
    const onChunk = vi.fn();
    const pending = consumeResponse(incoming as unknown as IncomingMessage, "https://example.test/body", 2, onChunk);

    await expect(pending).rejects.toThrow("example.test exceeds the 2-byte limit");
    expect(onChunk).not.toHaveBeenCalled();
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("destroys the response and rejects before delivering an oversized chunk", async () => {
    const incoming = response();
    const onChunk = vi.fn();
    const pending = consumeResponse(incoming as unknown as IncomingMessage, "https://example.test/body", 2, onChunk);

    incoming.emit("data", Buffer.from("ok"));
    incoming.emit("data", Buffer.from("!"));

    await expect(pending).rejects.toThrow("example.test exceeds the 2-byte limit");
    expect(onChunk).toHaveBeenCalledOnce();
    expect(onChunk).toHaveBeenCalledWith(Buffer.from("ok"));
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("rejects a response that ends before its Content-Length is received", async () => {
    const incoming = response({ "content-length": "5" });
    const pending = consumeResponse(incoming as unknown as IncomingMessage, "https://example.test/body", 5, vi.fn());

    incoming.emit("data", Buffer.from("hi"));
    incoming.emit("end");

    await expect(pending).rejects.toThrow("example.test ended with an incomplete body");
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });
});

describe("readResponseText", () => {
  it("preserves a multi-byte UTF-8 code point split across chunks", async () => {
    const incoming = response({ "content-length": "3" });
    const pending = readResponseText(incoming as unknown as IncomingMessage, "https://example.test/body", 3);
    const bytes = Buffer.from("€");

    incoming.emit("data", bytes.subarray(0, 1));
    incoming.emit("data", bytes.subarray(1));
    incoming.emit("end");

    await expect(pending).resolves.toBe("€");
    expect(incoming.destroy).not.toHaveBeenCalled();
  });
});
describe("consumeResponse validation edge cases (#865)", () => {
  it.each([0, -1, NaN, 1.5, Number.POSITIVE_INFINITY])(
    "rejects invalid limit %s and destroys the response",
    async (limit) => {
      const incoming = response();
      const pending = consumeResponse(
        incoming as unknown as IncomingMessage,
        "https://example.test/body",
        limit,
        vi.fn(),
      );

      await expect(pending).rejects.toThrow(/positive safe integer/);
      expect(incoming.destroy).toHaveBeenCalledOnce();
    },
  );

  it("destroys the response when the URL is invalid", async () => {
    const incoming = response();
    const pending = consumeResponse(incoming as unknown as IncomingMessage, "not a url", 10, vi.fn());

    await expect(pending).rejects.toThrow(/Invalid HTTP response URL/);
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it.each([
    ["non-numeric", "abc"],
    ["negative", "-1"],
    ["fractional", "1.5"],
    ["unsafe integer", "99999999999999999999"],
  ])("rejects a %s content-length header", async (_name, value) => {
    const incoming = response({ "content-length": value });
    const pending = consumeResponse(
      incoming as unknown as IncomingMessage,
      "https://example.test/body",
      100,
      vi.fn(),
    );

    await expect(pending).rejects.toThrow(/Content-Length/);
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("rejects array-valued content-length headers unless they contain one valid value", async () => {
    const multiple = response({ "content-length": ["2", "3"] } as unknown as IncomingMessage["headers"]);
    await expect(
      consumeResponse(multiple as unknown as IncomingMessage, "https://example.test/body", 100, vi.fn()),
    ).rejects.toThrow(/Content-Length/);
    expect(multiple.destroy).toHaveBeenCalledOnce();

    const single = response({ "content-length": ["2"] } as unknown as IncomingMessage["headers"]);
    const pending = consumeResponse(
      single as unknown as IncomingMessage,
      "https://example.test/body",
      100,
      vi.fn(),
    );
    single.emit("data", Buffer.from("ok"));
    single.emit("end");
    await expect(pending).resolves.toBeUndefined();
  });
});

describe("consumeResponse stream lifecycle and limits (#899)", () => {
  const url = "https://example.test/body";

  it("rejects and destroys on a response error event", async () => {
    const incoming = response();
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 10, vi.fn());
    const failure = new Error("socket reset");

    incoming.emit("error", failure);

    await expect(pending).rejects.toBe(failure);
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("rejects and destroys on an aborted response", async () => {
    const incoming = response();
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 10, vi.fn());

    incoming.emit("aborted");

    await expect(pending).rejects.toThrow("example.test was aborted");
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("rejects and destroys when close occurs before end", async () => {
    const incoming = response();
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 10, vi.fn());

    incoming.emit("close");

    await expect(pending).rejects.toThrow("example.test ended prematurely");
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("rejects an incomplete response without Content-Length when complete is false", async () => {
    const incoming = response({}, false);
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 10, vi.fn());

    incoming.emit("data", Buffer.from("partial"));
    incoming.emit("end");

    await expect(pending).rejects.toThrow("example.test ended with an incomplete body");
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("rejects safely when onChunk throws", async () => {
    const incoming = response({ "content-length": "2" });
    const failure = new Error("consumer failed");
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 2, () => {
      throw failure;
    });

    incoming.emit("data", Buffer.from("ok"));

    await expect(pending).rejects.toBe(failure);
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("normalizes a non-Error throw from onChunk into a rejection", async () => {
    const incoming = response({ "content-length": "2" });
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 2, () => {
      throw "boom";
    });

    incoming.emit("data", Buffer.from("ok"));

    await expect(pending).rejects.toThrow("boom");
    expect(incoming.destroy).toHaveBeenCalledOnce();
  });

  it("accepts string-typed data chunks as UTF-8 bytes", async () => {
    const incoming = response({ "content-length": "3" });
    const chunks: Buffer[] = [];
    const pending = consumeResponse(incoming as unknown as IncomingMessage, url, 3, (chunk) => {
      chunks.push(chunk);
    });

    incoming.emit("data", "aé");
    incoming.emit("end");

    await expect(pending).resolves.toBeUndefined();
    expect(Buffer.concat(chunks).toString("utf8")).toBe("aé");
    incoming.removeAllListeners();
  });

  it("accepts exactly the byte limit and rejects limit plus one", async () => {
    const atLimit = response({ "content-length": "4" });
    const atLimitChunks: Buffer[] = [];
    const ok = consumeResponse(atLimit as unknown as IncomingMessage, url, 4, (chunk) => {
      atLimitChunks.push(chunk);
    });
    atLimit.emit("data", Buffer.from("abcd"));
    atLimit.emit("end");
    await expect(ok).resolves.toBeUndefined();
    expect(Buffer.concat(atLimitChunks).toString("utf8")).toBe("abcd");

    const overLimit = response();
    const onChunk = vi.fn();
    const bad = consumeResponse(overLimit as unknown as IncomingMessage, url, 4, onChunk);
    overLimit.emit("data", Buffer.from("abcde"));
    await expect(bad).rejects.toThrow("example.test exceeds the 4-byte limit");
    expect(onChunk).not.toHaveBeenCalled();
    expect(overLimit.destroy).toHaveBeenCalledOnce();
  });

  it("readResponseText handles string chunks and rejects limit plus one", async () => {
    const incoming = response({ "content-length": "3" });
    const pending = readResponseText(incoming as unknown as IncomingMessage, url, 3);
    incoming.emit("data", "aé");
    incoming.emit("end");
    await expect(pending).resolves.toBe("aé");

    const oversized = response();
    const bad = readResponseText(oversized as unknown as IncomingMessage, url, 2);
    oversized.emit("data", "abc");
    await expect(bad).rejects.toThrow("example.test exceeds the 2-byte limit");
  });
});
