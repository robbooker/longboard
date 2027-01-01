/** #384: rows of the members tables (supabase/migrations/20261109100000_members_stripe.sql). */
export type MemberPerson = {
  directory_created?: boolean;
  id: string;
  email: string;
  name: string | null;
  stripe_customer_id: string | null;
  chat_account_id: string | null;
  linked_at?: string | null;
  created_at?: string;
  /** #390: the welcome email (null = never asked for). */
  welcome_status?: "pending" | "sent" | "failed" | "not_needed" | null;
  welcome_kind?: "club" | "longboard" | null;
  welcome_attempts?: number;
  welcome_sent_at?: string | null;
  welcome_error?: string | null;
  welcome_updated_at?: string | null;
  /** Liz, 12-18: opted out of promotional email (the link under Email 01's P.S.); null = not. */
  promo_opted_out_at?: string | null;
};

export type MemberPurchase = {
  id: string;
  person_id: string;
  product_key: string | null;
  kind: "subscription" | "one_time";
  status: string;
  stripe_customer_id: string | null;
  stripe_checkout_session_id: string | null;
  stripe_subscription_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_invoice_id: string | null;
  stripe_price_id: string | null;
  stripe_product_id: string | null;
  amount: number | null;
  currency: string | null;
  livemode: boolean;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  canceled: boolean;
  canceled_at: string | null;
  refunded: boolean;
  refunded_amount: number;
  last_event_at: string | null;
  event_ids: string[];
  /** The webinar registration whose offer link this checkout came from (Stripe client_reference_id); null when none. */
  webinar_registration_id?: string | null;
  /**
   * An add-on bought in the same checkout (e.g. BSC Inner Circle on the club's Payment Link): the
   * main purchase's id. The add-on row has no checkout session id of its own (that stays unique to
   * the main row); (parent_purchase_id, product_key) is unique. Null on every main purchase.
   */
  parent_purchase_id?: string | null;
  /** Where an Inner Circle purchase came from: the club checkout's box, the app's upgrade page or the welcome email's P.S. */
  source?: "checkout" | "app" | "email" | null;
  /** The email typed at checkout, when an upgrade reference attached the purchase to another person. */
  checkout_email?: string | null;
  /** The Inner Circle upgrade email (Email 03) for this purchase. */
  upgrade_email_status?: "pending" | "sent" | "failed" | null;
  upgrade_email_at?: string | null;
  /**
   * This purchase's welcome email (Email 01 or 02), once per purchase. null: recorded before
   * per-purchase welcomes, or not a welcome purchase (never emailed); 'due': new, not claimed yet
   * (set by the Stripe handler on the insert that first records a qualifying purchase).
   */
  welcome_email_status?: "due" | "pending" | "sent" | "failed" | "not_needed" | null;
  welcome_email_attempts?: number;
  welcome_email_at?: string | null;
  /**
   * Chargebacks (Stripe disputes) on charges that paid for this purchase: each one is a row of
   * member_purchase_disputes. dispute_hold is the access rule from all of them: 'open' while any
   * chargeback is open, 'lost' once any was lost (no access either way); null otherwise (none,
   * all won or closed, or only inquiries). The other dispute_* fields show the one that matters
   * most (lost, then open, then an open inquiry, then the latest). See lib/members/disputes.ts.
   */
  dispute_hold?: "open" | "lost" | null;
  dispute_id?: string | null;
  dispute_status?: string | null;
  dispute_inquiry?: boolean | null;
  dispute_reason?: string | null;
  dispute_amount?: number | null;
  disputed_at?: string | null;
  dispute_evidence_due_by?: string | null;
  dispute_closed_at?: string | null;
  created_at: string;
  updated_at?: string;
};

export type MemberEntitlement = {
  id: string;
  person_id: string;
  entitlement_key: string;
  product_key: string | null;
  purchase_id: string | null;
  starts_at: string;
  ends_at: string | null;
  granted_by: "stripe" | "admin" | "public-door";
  granted_by_user: string | null;
  note: string | null;
  revoked_at: string | null;
  revoked_by: "stripe" | "admin" | null;
  revoked_by_user: string | null;
  revoked_reason: string | null;
  created_at?: string;
};

/** One Stripe dispute on one purchase (member_purchase_disputes); a dispute on a club + Inner Circle checkout has a row for each. */
export type MemberDispute = {
  dispute_id: string;
  purchase_id: string;
  status: string;
  /** An inquiry (not a chargeback yet): never switches access off. */
  inquiry: boolean;
  reason: string | null;
  amount: number | null;
  currency: string | null;
  charge_id: string | null;
  payment_intent_id: string | null;
  disputed_at: string | null;
  evidence_due_by: string | null;
  closed_at: string | null;
  event_ids: string[];
  created_at?: string;
  updated_at?: string;
};

export type MemberProduct = { key: string; name: string; access_days: number | null; active: boolean; entitlements: string[] };

export type PurchaseLookup = "stripe_checkout_session_id" | "stripe_subscription_id" | "stripe_payment_intent_id" | "stripe_invoice_id";

export type StripeEventRecord = { id: string; type: string; livemode: boolean; created: Date; objectId: string | null };

/** Everything the Stripe event handler reads or writes. Supabase in the app, memory in tests. */
export interface MemberStore {
  /** "new" the first time (or when an earlier try failed), "duplicate" once it was processed. */
  claimEvent(event: StripeEventRecord): Promise<"new" | "duplicate">;
  finishEvent(id: string, result: { outcome?: string; error?: string }): Promise<void>;
  personByEmail(email: string): Promise<MemberPerson | null>;
  personByCustomer(customerId: string): Promise<MemberPerson | null>;
  personById(id: string): Promise<MemberPerson | null>;
  /** Insert or update by email; a name or customer id fills in when given. */
  upsertPerson(email: string, fields: { name?: string | null; stripe_customer_id?: string | null }): Promise<MemberPerson>;
  purchaseBy(field: PurchaseLookup, value: string): Promise<MemberPurchase | null>;
  insertPurchase(row: Omit<MemberPurchase, "id" | "created_at" | "updated_at">): Promise<MemberPurchase>;
  updatePurchase(id: string, patch: Partial<MemberPurchase>): Promise<MemberPurchase>;
  purchaseById(id: string): Promise<MemberPurchase | null>;
  /** The add-on purchases recorded under a main purchase (parent_purchase_id), oldest first. */
  addonPurchases(parentId: string): Promise<MemberPurchase[]>;
  /** Our product key for the first of these Stripe ids (price_, prod_, plink_) that is mapped. */
  productForStripeIds(ids: string[]): Promise<string | null>;
  product(key: string): Promise<MemberProduct | null>;
  purchaseEntitlements(purchaseId: string): Promise<MemberEntitlement[]>;
  /** The person's active entitlement keys right now (any source), sorted. */
  personEntitlementKeys(personId: string): Promise<string[]>;
  insertEntitlement(row: Omit<MemberEntitlement, "id" | "created_at">): Promise<MemberEntitlement>;
  updateEntitlement(id: string, patch: Partial<MemberEntitlement>): Promise<void>;
  /**
   * Link a purchase to the webinar registration its checkout came from. "unknown_registration"
   * when no registration has that id (nothing is written). Optional: a store without it links nothing.
   */
  linkWebinarRegistration?(purchaseId: string, registrationId: string): Promise<"linked" | "unknown_registration">;
  /** The disputes recorded on a purchase (any order). */
  purchaseDisputes(purchaseId: string): Promise<MemberDispute[]>;
  /** Insert or replace one dispute's row for one purchase (by dispute_id + purchase_id). */
  saveDispute(row: Omit<MemberDispute, "created_at" | "updated_at">): Promise<MemberDispute>;
}
