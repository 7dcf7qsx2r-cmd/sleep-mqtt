import mqtt from "mqtt";
import { parseTopicIdentity } from "./policy.js";
import type { Store } from "./store.js";

const INGEST_FILTERS = [
  "+/+/up/#",
  "+/+/#",
  "/+/+/#",
  "sys/+/+/#",
  "/sys/+/+/#",
];

export function startBridge(store: Store, url: string, password: string, brokerStartedAt?: string): mqtt.MqttClient {
  const client = mqtt.connect(url, {
    clientId: "sleep-mqtt-bridge",
    username: "bridge",
    password,
    reconnectPeriod: 2000,
    clean: true,
  });

  let pulse: ReturnType<typeof setInterval> | undefined;
  let observedSince = new Date().toISOString();
  let lastStoredAt = Date.now();
  let pending = 0;
  function stopPulse() {
    clearInterval(pulse);
    pulse = undefined;
  }
  function heartbeat() {
    if (pending && Date.now() - lastStoredAt > 15_000) return;
    void store.recordBridgeHeartbeat?.(observedSince, brokerStartedAt)
      .catch((err: Error) => console.warn("[bridge] heartbeat failed", err.message));
  }

  client.on("connect", () => {
    stopPulse();
    console.log("[bridge] connected", url);
    client.subscribe(INGEST_FILTERS, { qos: 1 }, (err, granted) => {
      if (err || !granted?.length || granted.some((sub) => sub.qos === 128)) {
        console.warn("[bridge] subscribe failed", err?.message);
        return;
      }
      observedSince = new Date().toISOString();
      heartbeat();
      pulse = setInterval(heartbeat, 5000).unref();
    });
  });
  client.on("close", stopPulse);

  client.on("message", (topic, payload) => {
    const parsed = parseTopicIdentity(topic);
    if (!parsed) return;
    let body: unknown = payload.toString("utf8");
    try {
      body = JSON.parse(String(body));
    } catch {
      /* keep string */
    }
    pending += 1;
    void store.appendMessage({
      productKey: parsed.productKey,
      sn: parsed.sn,
      topic,
      payload: body,
    }).then(() => { lastStoredAt = Date.now(); }).catch((err: Error) => {
      observedSince = new Date().toISOString();
      console.warn("[bridge] ingest failed", err.message);
    }).finally(() => { pending -= 1; });
    console.log("[bridge] ingest", topic);
  });

  client.on("error", (err) => {
    console.warn("[bridge]", err.message);
  });

  return client;
}
