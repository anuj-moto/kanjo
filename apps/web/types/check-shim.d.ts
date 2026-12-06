// Only for type-checking lib/ without installing Next.js. The real app gets this from @types/node.
declare const process: { env: Record<string, string | undefined> };
