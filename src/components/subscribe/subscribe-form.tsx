"use client";

import Link from "@/components/link";
import { useTask } from "@/components/loading/navigation";
import { PushControl } from "@/components/subscribe/push-control";
import { TopicChips, type Topic } from "@/components/subscribe/topic-chips";
import { usePush } from "@/components/subscribe/use-push";
import { invalidateAccountSection } from "@/lib/account-cache";
import { useState } from "react";

export type { Topic };

/**
 * Choose topics (blog categories + Offers), then get them as browser
 * notifications and/or by email. A channel shows only when it is configured:
 * `pushKey` is the VAPID public key, `mailOn` whether mail can be sent.
 * The server decides what happens (src/lib/subscription-actions.ts).
 *
 * Closed, it is only the `startLabel` button; `open` starts it opened.
 * `preview` (local, no keys) shows the push button anyway; it then only
 * answers that notifications are not available.
 */
export function SubscribeForm({
  topics,
  preselected = [],
  offers: initialOffers = false,
  email: initialEmail = "",
  pushKey,
  mailOn,
  preview = false,
  open: initialOpen = false,
  startLabel = "Turn on",
  onChanged,
}: {
  topics: Topic[];
  preselected?: string[];
  offers?: boolean;
  email?: string;
  pushKey: string | null;
  mailOn: boolean;
  preview?: boolean;
  open?: boolean;
  startLabel?: string;
  onChanged?: () => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  /** Topics followed after push was turned on here; shows the done line instead of the form. */
  const [subscribed, setSubscribed] = useState<number | null>(null);
  const [chosen, setChosen] = useState<string[]>(preselected);
  const [offers, setOffers] = useState(initialOffers);
  const [email, setEmail] = useState(initialEmail);
  const [website, setWebsite] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [mailDone, setMailDone] = useState<"review" | "saved" | null>(null);
  const { busy, track } = useTask();
  const push = usePush(pushKey);

  const choose = (nextChosen: string[], nextOffers: boolean) => {
    setChosen(nextChosen);
    setOffers(nextOffers);
  };

  /** Runs an action with the shared error/message handling; refuses an empty choice first. */
  const act = (work: () => Promise<string | void>) =>
    track(async () => {
      setError("");
      setMessage("");
      if (!chosen.length && !offers) {
        setError("Choose at least one topic.");
        return;
      }
      try {
        const done = await work();
        if (done) setMessage(done);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "Something went wrong. Try again.");
      }
    });

  const enablePush = () =>
    act(async () => {
      const reply = await push.enable(chosen, offers);
      const nextChosen = reply.categories ?? chosen;
      setChosen(nextChosen);
      setSubscribed(topics.filter(topic => nextChosen.includes(topic._id)).length + ((reply.offers ?? offers) ? 1 : 0));
      invalidateAccountSection("notifications");
      onChanged?.();
    });

  const disablePush = () =>
    track(async () => {
      setError("");
      await push.disable();
      setMessage("Notifications are off in this browser.");
      invalidateAccountSection("notifications");
      onChanged?.();
    });

  const subscribeMail = (event: React.FormEvent) => {
    event.preventDefault();
    return act(async () => {
      const response = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, categories: chosen, offers, website }),
      });
      const reply = (await response.json()) as { result?: "review" | "saved"; error?: string };
      if (!response.ok || !reply.result) throw new Error(reply.error || "Could not subscribe. Try again.");
      setMailDone(reply.result);
      invalidateAccountSection("notifications");
      onChanged?.();
    });
  };

  if (!open) {
    return (
      <div className="subscribe-start">
        <button className="button button-dark" type="button" onClick={() => setOpen(true)}>
          {startLabel} <span>→</span>
        </button>
      </div>
    );
  }

  if (subscribed !== null) {
    return (
      <div className="subscribe-form">
        <p className="subscribe-done" role="status">
          <b>✓</b> You&apos;re subscribed to {subscribed} {subscribed === 1 ? "topic" : "topics"} on this device.{" "}
          <Link className="text-link" href="/subscribe/manage">
            Manage <span>→</span>
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="subscribe-form">
      <TopicChips topics={topics} chosen={chosen} offers={offers} onChange={choose} />

      {pushKey || preview ? <PushControl state={push.state} busy={busy} onEnable={enablePush} onDisable={disablePush} /> : null}

      {mailOn ? (
        mailDone ? (
          <p className="form-message" role="status">
            {mailDone === "saved" ? "Your email topics are saved." : "Your request has been received for review. If approved, you will receive a confirmation link by email."}
          </p>
        ) : (
          <form className="subscribe-mail" onSubmit={subscribeMail}>
            {/* Hidden from people; a bot that fills it is ignored by the server. */}
            <input className="subscribe-trap" tabIndex={-1} autoComplete="off" aria-hidden="true" value={website} onChange={event => setWebsite(event.target.value)} name="website" />
            <div className="subscribe-row">
              <label className="auth-field">
                <span>{pushKey ? "Or by email" : "Email address"}</span>
                <input type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="you@example.com" required autoComplete="email" />
              </label>
              <button className={pushKey ? "button button-light" : "button button-dark"} type="submit" disabled={busy}>
                {busy ? "Submitting…" : "Request email updates"}
              </button>
            </div>
            <p className="subscribe-note">Our team reviews email requests before sending a confirmation link. You are subscribed only after you confirm.</p>
          </form>
        )
      ) : null}

      {message ? <p className="form-message" role="status">{message}</p> : null}
      {error ? <p className="form-error">{error}</p> : null}
    </div>
  );
}
