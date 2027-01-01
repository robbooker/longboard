import "./chat-members-join-preload.mjs";
const localFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  if (url.endsWith("/functions/v1/chat-membership-export"))
    return localFetch("http://127.0.0.1:54981/test/membership-export", init);
  return localFetch(input, init);
};
