'use strict';
const path = require('node:path');
const { attachGainers } = require('./gainers-adapter.cjs');

// Coordinates SIGINT/SIGTERM across all relays attached to the same process/signals
// emitter so every relay drains before closing the shared TDLib client once.
const shutdownRegistries = new WeakMap();

function registerShutdown({ signals, client, exit, emit, close }) {
  let entry = shutdownRegistries.get(signals);
  if (!entry) {
    entry = { closers: new Set(), client, exit, emit, finishing: false };
    const finish = code => {
      if (entry.finishing) return;
      entry.finishing = true;
      signals.removeListener('SIGINT', entry.interrupt);
      signals.removeListener('SIGTERM', entry.terminate);
      shutdownRegistries.delete(signals);
      const pending = [...entry.closers];
      entry.closers.clear();
      void Promise.all(pending.map(fn => Promise.resolve().then(() => fn())))
        .then(() => entry.client.close())
        .then(() => entry.exit(code))
        .catch(() => {
          entry.emit({ event: 'shutdown-failed' });
          entry.exit(1);
        });
    };
    entry.interrupt = () => finish(130);
    entry.terminate = () => finish(0);
    signals.once('SIGINT', entry.interrupt);
    signals.once('SIGTERM', entry.terminate);
    shutdownRegistries.set(signals, entry);
  }
  entry.closers.add(close);
  return () => {
    entry.closers.delete(close);
    if (entry.closers.size === 0 && !entry.finishing) {
      signals.removeListener('SIGINT', entry.interrupt);
      signals.removeListener('SIGTERM', entry.terminate);
      shutdownRegistries.delete(signals);
    }
  };
}

async function attachConfiguredGainers({ client, channel, env = process.env,
  signals = process, log = console.log, attach = attachGainers,
  exit = code => process.exit(code) }) {
  if (env.CHAT_GAINERS_ENABLED !== '1') return null;
  const emit = data => { try { log(JSON.stringify({ component: 'chat-gainers', ...data })); } catch {} };
  try {
    const expected = env.CHAT_GAINERS_TELEGRAM_CHANNEL_ID;
    if (!expected || String(channel.id) !== expected) throw new Error('source mismatch');
    if (!path.isAbsolute(env.CHAT_GAINERS_STATE_FILE || '')) throw new Error('state path required');
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(env.CHAT_GAINERS_START_AT || '')) throw new Error('fixed UTC activation required');
    const handle = await attach({ client, config: {
      sourceChannelId: expected,
      activationAt: env.CHAT_GAINERS_START_AT,
      destination: env.CHAT_GAINERS_INGEST_URL,
      token: env.CHAT_GAINERS_INGEST_TOKEN,
      stateFile: env.CHAT_GAINERS_STATE_FILE,
    }, report: event => emit({ event: event.event, sourceMessageId: event.sourceMessageId, status: event.status }) });
    let shutdown;
    const unregister = registerShutdown({
      signals, client, exit, emit,
      close: () => {
        if (!shutdown) shutdown = Promise.resolve().then(() => handle.stop());
        return shutdown;
      },
    });
    const close = () => {
      if (shutdown) return shutdown;
      unregister();
      shutdown = Promise.resolve().then(() => handle.stop());
      return shutdown;
    };
    emit({ event: 'attached', sourceChannelId: String(channel.id), sourceTitle: String(channel.title || '') });
    return { stop: close };
  } catch {
    // Never print thrown configuration errors: they may include a credential or
    // malformed URL. Gainers disables itself; TraderRadio keeps running.
    emit({ event: 'disabled-invalid-configuration', sourceChannelId: String(channel.id), sourceTitle: String(channel.title || '') });
    return null;
  }
}

async function attachConfiguredOptions({ client, channel, env = process.env,
  signals = process, log = console.log, attach = attachGainers,
  exit = code => process.exit(code) }) {
  if (env.CHAT_OPTIONS_ENABLED !== '1') return null;
  const emit = data => { try { log(JSON.stringify({ component: 'chat-options', ...data })); } catch {} };
  const expected = env.CHAT_OPTIONS_TELEGRAM_CHANNEL_ID;
  let resolved = channel;
  try {
    if (!expected || !/^-?\d+$/.test(expected) || !Number.isSafeInteger(Number(expected))) throw new Error('invalid source channel');
    if (!path.isAbsolute(env.CHAT_OPTIONS_STATE_FILE || '')) throw new Error('state path required');
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(env.CHAT_OPTIONS_START_AT || '')) throw new Error('fixed UTC activation required');
    const parsedUrl = new URL(env.CHAT_OPTIONS_INGEST_URL || '');
    if (parsedUrl.protocol !== 'https:' || parsedUrl.pathname !== '/api/chat/options/ingest') throw new Error('options destination required');
    if (!resolved) {
      if (typeof client?.invoke !== 'function') throw new Error('client invoke required');
      resolved = await client.invoke({ _: 'getChat', chat_id: Number(expected) });
    }
    if (!resolved || String(resolved.id) !== expected) throw new Error('source mismatch');
    const handle = await attach({ client, config: {
      sourceChannelId: expected,
      activationAt: env.CHAT_OPTIONS_START_AT,
      destination: env.CHAT_OPTIONS_INGEST_URL,
      token: env.CHAT_OPTIONS_INGEST_TOKEN,
      stateFile: env.CHAT_OPTIONS_STATE_FILE,
    }, report: event => emit({ event: event.event, sourceMessageId: event.sourceMessageId, status: event.status }) });
    let shutdown;
    const unregister = registerShutdown({
      signals, client, exit, emit,
      close: () => {
        if (!shutdown) shutdown = Promise.resolve().then(() => handle.stop());
        return shutdown;
      },
    });
    const close = () => {
      if (shutdown) return shutdown;
      unregister();
      shutdown = Promise.resolve().then(() => handle.stop());
      return shutdown;
    };
    emit({ event: 'attached', sourceChannelId: String(resolved.id), sourceTitle: String(resolved.title || '') });
    return { stop: close };
  } catch {
    // Never print thrown configuration errors: they may include a credential or
    // malformed URL. Options disables itself; Gainers and TraderRadio keep running.
    emit({ event: 'disabled-invalid-configuration', sourceChannelId: String(resolved?.id ?? expected ?? ''), sourceTitle: String(resolved?.title || '') });
    return null;
  }
}

async function attachConfiguredRelays(options) {
  const gainers = await attachConfiguredGainers(options);
  const optionsRelay = await attachConfiguredOptions({ ...options, channel: undefined });
  return {
    gainers,
    options: optionsRelay,
    stop: async () => {
      await Promise.all([gainers?.stop(), optionsRelay?.stop()]);
    },
  };
}

module.exports = { attachConfiguredGainers, attachConfiguredOptions, attachConfiguredRelays };
