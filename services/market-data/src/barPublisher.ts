import { createRealtimeClient } from "@ably/pubsub-server";
import type { Config } from "./config.js";
import type { Logger } from "./logger.js";
import { chartChannelName, type NormalizedBar } from "./marketTypes.js";

export type BarPublisher = {
  publishBar: (bar: NormalizedBar) => void;
  close: () => void;
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createBarPublisher(config: Config, logger: Logger): BarPublisher {
  if (config.publishMode === "disabled") {
    logger.info("bar_publisher_disabled");
    return {
      publishBar: () => {},
      close: () => {},
    };
  }

  if (!config.ablyApiKey) {
    throw new Error("ABLY_API_KEY is required when MARKET_DATA_PUBLISH_MODE=ably");
  }

  const client = createRealtimeClient({
    key: config.ablyApiKey,
    clientId: "longboard-market-data",
  });

  client.connection.on("connected", () => {
    logger.info("ably_connected");
  });

  client.connection.on("disconnected", (change) => {
    logger.warn("ably_disconnected", {
      reason: change.reason?.message,
    });
  });

  client.connection.on("suspended", (change) => {
    logger.warn("ably_suspended", {
      reason: change.reason?.message,
    });
  });

  client.connection.on("failed", (change) => {
    logger.error("ably_failed", {
      reason: change.reason?.message,
    });
  });

  return {
    publishBar: (bar) => {
      const channelName = chartChannelName(bar.symbol, bar.resolution);
      const channel = client.channels.get(channelName);

      void channel
        .publish("bar", bar)
        .then(() => {
          logger.info("ably_bar_published", {
            channel: channelName,
            symbol: bar.symbol,
            resolution: bar.resolution,
            time: bar.time,
          });
        })
        .catch((err: unknown) => {
          logger.error("ably_publish_failed", {
            channel: channelName,
            symbol: bar.symbol,
            resolution: bar.resolution,
            time: bar.time,
            error: errorMessage(err),
          });
        });
    },
    close: () => {
      client.close();
    },
  };
}
