/**
 * File: src/leasing/leasing-status.ts
 * Purpose: The 3 status flows of the Leasing module (Step 38) in ONE place (the front end keeps the same tables in
 *          features/leasing/status.ts — keep both in step). Unit-tested in leasing-status.spec.ts.
 *          ENQUIRY:  NEW → VIEWING → OFFERED → WON (a contract was made) | LOST (reason); OFFERED → VIEWING (offer
 *                    rejected / withdrawn, still looking). WON and LOST are final.
 *          OFFER:    DRAFT → PENDING_APPROVAL (needs an approver) | APPROVED (no approval needed) → ACCEPTED (the
 *                    prospect accepted, by validUntil) → CONTRACTED (a contract was made from it);
 *                    PENDING_APPROVAL → REJECTED (reason); open ones → WITHDRAWN; PENDING / APPROVED → EXPIRED (office
 *                    action after validUntil — "expired" is otherwise computed, no scheduler).
 *          CONTRACT: DRAFT → SIGNED → ACTIVE (move-in / start, on or after the start date) → RENEWED (its renewal was
 *                    activated) | TERMINATED (early end) | EXPIRED (closed after the end date); DRAFT / SIGNED → CANCELLED.
 *                    "Expiring" / "ended — not renewed" are computed (lease-rules.ts), never stored.
 */
import type { ContractStatus, LeaseEnquiryStatus, LeaseOfferStatus } from "../generated/prisma/client.js";

// ---------- Enquiries ----------

export const ENQUIRY_TRANSITIONS: Record<LeaseEnquiryStatus, readonly LeaseEnquiryStatus[]> = {
    NEW: ["VIEWING", "OFFERED", "LOST"],
    VIEWING: ["OFFERED", "LOST"],
    OFFERED: ["VIEWING", "WON", "LOST"],
    WON: [],
    LOST: [],
};

export const ENQUIRY_STATUS_LABEL: Record<LeaseEnquiryStatus, string> = {
    NEW: "New",
    VIEWING: "Viewing",
    OFFERED: "Offered",
    WON: "Won",
    LOST: "Lost",
};

export const OPEN_ENQUIRY_STATUSES: LeaseEnquiryStatus[] = ["NEW", "VIEWING", "OFFERED"];

// ---------- Offers ----------

export const OFFER_TRANSITIONS: Record<LeaseOfferStatus, readonly LeaseOfferStatus[]> = {
    DRAFT: ["PENDING_APPROVAL", "APPROVED", "WITHDRAWN"],
    PENDING_APPROVAL: ["APPROVED", "REJECTED", "WITHDRAWN", "EXPIRED"],
    APPROVED: ["ACCEPTED", "WITHDRAWN", "EXPIRED"],
    ACCEPTED: ["CONTRACTED", "WITHDRAWN"],
    REJECTED: [],
    CONTRACTED: [],
    WITHDRAWN: [],
    EXPIRED: [],
};

export const OFFER_STATUS_LABEL: Record<LeaseOfferStatus, string> = {
    DRAFT: "Draft",
    PENDING_APPROVAL: "Waiting for approval",
    APPROVED: "Approved",
    REJECTED: "Rejected",
    ACCEPTED: "Accepted",
    CONTRACTED: "Contracted",
    WITHDRAWN: "Withdrawn",
    EXPIRED: "Expired",
};

// Not final yet (closedAt null)
export const OPEN_OFFER_STATUSES: LeaseOfferStatus[] = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "ACCEPTED"];

// Hold the unit for their dates (a draft doesn't: it is still being written)
export const HOLDING_OFFER_STATUSES: LeaseOfferStatus[] = ["PENDING_APPROVAL", "APPROVED", "ACCEPTED"];

// "Valid until" matters only before the prospect accepted
export const EXPIRABLE_OFFER_STATUSES: LeaseOfferStatus[] = ["PENDING_APPROVAL", "APPROVED"];

// ---------- Contracts ----------

export const CONTRACT_TRANSITIONS: Record<ContractStatus, readonly ContractStatus[]> = {
    DRAFT: ["SIGNED", "CANCELLED"],
    SIGNED: ["ACTIVE", "CANCELLED"],
    ACTIVE: ["RENEWED", "TERMINATED", "EXPIRED"],
    RENEWED: [],
    TERMINATED: [],
    EXPIRED: [],
    CANCELLED: [],
};

export const CONTRACT_STATUS_LABEL: Record<ContractStatus, string> = {
    DRAFT: "Draft",
    SIGNED: "Signed",
    ACTIVE: "Active",
    RENEWED: "Renewed",
    TERMINATED: "Terminated",
    EXPIRED: "Expired",
    CANCELLED: "Cancelled",
};

// Hold their units for their dates (no second lease / agreement may overlap them)
export const HOLDING_CONTRACT_STATUSES: ContractStatus[] = ["DRAFT", "SIGNED", "ACTIVE"];

// ---------- Moves ----------

type Flow<S extends string> = { transitions: Record<S, readonly S[]>; labels: Record<S, string>; noun: string };

const ENQUIRY_FLOW: Flow<LeaseEnquiryStatus> = { transitions: ENQUIRY_TRANSITIONS, labels: ENQUIRY_STATUS_LABEL, noun: "enquiry" };
const OFFER_FLOW: Flow<LeaseOfferStatus> = { transitions: OFFER_TRANSITIONS, labels: OFFER_STATUS_LABEL, noun: "offer" };
const CONTRACT_FLOW: Flow<ContractStatus> = { transitions: CONTRACT_TRANSITIONS, labels: CONTRACT_STATUS_LABEL, noun: "contract" };

// The readable message for a move that isn't allowed, or null when it is
function moveProblem<S extends string>(flow: Flow<S>, from: S, to: S): string | null {
    if (flow.transitions[from].includes(to)) return null;
    if (flow.transitions[from].length === 0) return `This ${flow.noun} is already ${flow.labels[from].toLowerCase()}`;
    const article = /^[aeiou]/.test(flow.noun) ? "An" : "A";
    return `${article} ${flow.noun} that is "${flow.labels[from]}" can't be set to "${flow.labels[to]}"`;
}

export const enquiryMoveProblem = (from: LeaseEnquiryStatus, to: LeaseEnquiryStatus) => moveProblem(ENQUIRY_FLOW, from, to);
export const offerMoveProblem = (from: LeaseOfferStatus, to: LeaseOfferStatus) => moveProblem(OFFER_FLOW, from, to);
export const contractMoveProblem = (from: ContractStatus, to: ContractStatus) => moveProblem(CONTRACT_FLOW, from, to);
