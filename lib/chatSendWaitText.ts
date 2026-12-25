/**
 * What a message that is waiting to send says about why.
 *
 * It used to say "Waiting for connection" every time, which blames the member's internet even when
 * their internet is fine and the chat itself did not answer. Now the connection is named only when
 * the browser says it has none; otherwise the row says what is true either way: the message is
 * saved and will send by itself.
 */
export const SEND_WAIT_OFFLINE = "Waiting for connection. It will send when you’re back online.";
export const SEND_WAIT_NO_ANSWER =
  "Waiting to send. Your message is saved and will go by itself when the chat answers.";

export const sendWaitText = (offline: boolean) => (offline ? SEND_WAIT_OFFLINE : SEND_WAIT_NO_ANSWER);
