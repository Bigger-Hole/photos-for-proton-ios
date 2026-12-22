// The Drive SDK uses the standard Base64 alphabet, but older iOS WebKit lacks these methods.
if (typeof Uint8Array.fromBase64 !== "function") {
  Object.defineProperty(Uint8Array, "fromBase64", {
    configurable: true,
    writable: true,
    value: (value: string) => Uint8Array.from(atob(value), byte => byte.charCodeAt(0)),
  });
}

if (typeof Uint8Array.prototype.toBase64 !== "function") {
  Object.defineProperty(Uint8Array.prototype, "toBase64", {
    configurable: true,
    writable: true,
    value(this: Uint8Array) {
      const chunks: string[] = [];
      for (let start = 0; start < this.length; start += 8192) {
        chunks.push(String.fromCharCode(...this.subarray(start, start + 8192)));
      }
      return btoa(chunks.join(""));
    },
  });
}
