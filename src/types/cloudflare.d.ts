export {};

declare global {
  interface CloudflareEdgeCache {
    match(
      request: RequestInfo | URL,
      options?: { ignoreMethod?: boolean },
    ): Promise<Response | undefined>;
    put(request: RequestInfo | URL, response: Response): Promise<void>;
    delete(request: RequestInfo | URL, options?: { ignoreMethod?: boolean }): Promise<boolean>;
  }

  interface CloudflareCacheStorage {
    readonly default: CloudflareEdgeCache;
    open(cacheName: string): Promise<CloudflareEdgeCache>;
  }

  // Available in Cloudflare Workers isolates; undefined in Node.js 20+.
  var caches: CloudflareCacheStorage | undefined;
}
