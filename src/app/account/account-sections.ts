/**
 * SSOT definition for all /account SPA sections, labels, URLs, and PageHero copy.
 */

export type AccountSectionId =
  | "overview"
  | "purchases"
  | "profile"
  | "posts"
  | "offers"
  | "saved"
  | "notifications";

export type AccountSectionMeta = {
  id: AccountSectionId;
  label: string;
  description: string;
  clientOnly?: boolean;
  liveKind?: "purchases" | "offers";
  hero: {
    eyebrow: string;
    title: string;
    text: string;
  };
};

export const ACCOUNT_SECTIONS: readonly AccountSectionMeta[] = [
  {
    id: "overview",
    label: "Overview",
    description: "Your personal account shortcuts.",
    hero: {
      eyebrow: "YOUR ACCOUNT",
      title: "My Account.",
      text: "Your profile, posts, offers and preferences in one place.",
    },
  },
  {
    id: "purchases",
    label: "My purchases",
    description: "Your plans and their status. Each one opens in your client portal.",
    clientOnly: true,
    liveKind: "purchases",
    hero: {
      eyebrow: "YOUR ACCOUNT",
      title: "My purchases.",
      text: "The plans you bought and where each one stands.",
    },
  },
  {
    id: "profile",
    label: "My profile",
    description: "Your account details and public community profile.",
    hero: {
      eyebrow: "YOUR ACCOUNT",
      title: "My profile.",
      text: "Your account details and public community profile.",
    },
  },
  {
    id: "posts",
    label: "My posts",
    description: "Find your drafts, submissions and published posts.",
    hero: {
      eyebrow: "YOUR ACCOUNT",
      title: "My posts.",
      text: "Everything you have written, with where each post stands in review.",
    },
  },
  {
    id: "offers",
    label: "My offers",
    description: "View your reserved offers and payment deadlines.",
    liveKind: "offers",
    hero: {
      eyebrow: "YOUR ACCOUNT",
      title: "My offers.",
      text: "Your reserved offers and their payment deadlines. Expired offers stay in your history.",
    },
  },
  {
    id: "saved",
    label: "Saved posts",
    description: "Return to articles you saved for later.",
    hero: {
      eyebrow: "YOUR ACCOUNT",
      title: "Saved posts.",
      text: "Everything you saved with the Save button, newest first.",
    },
  },
  {
    id: "notifications",
    label: "Notification preferences",
    description: "Choose your topics and notification channels.",
    hero: {
      eyebrow: "NOTIFICATIONS",
      title: "Your notifications.",
      text: "Choose the topics you hear about, and where.",
    },
  },
];

const SECTION_MAP = new Map<string, AccountSectionMeta>(ACCOUNT_SECTIONS.map(item => [item.id, item]));

export function accountSectionOf(raw?: string | null): AccountSectionId {
  if (raw && SECTION_MAP.has(raw)) return raw as AccountSectionId;
  return "overview";
}

export function accountSectionMeta(section: AccountSectionId): AccountSectionMeta {
  return SECTION_MAP.get(section) ?? ACCOUNT_SECTIONS[0];
}

export function accountHref(section: AccountSectionId = "overview", extraQuery?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  if (section !== "overview") params.set("section", section);
  if (extraQuery) {
    for (const [key, value] of Object.entries(extraQuery)) {
      if (value) params.set(key, value);
    }
  }
  const query = params.toString();
  return query ? `/account?${query}` : "/account";
}

export function accountNavItems(isClient: boolean): AccountSectionMeta[] {
  return ACCOUNT_SECTIONS.filter(item => !item.clientOnly || isClient);
}

export function accountOverviewCards(isClient: boolean): AccountSectionMeta[] {
  return ACCOUNT_SECTIONS.filter(item => item.id !== "overview" && (!item.clientOnly || isClient));
}
