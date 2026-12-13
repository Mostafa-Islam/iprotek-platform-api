/**
 * File: src/leasing/leasing-status.spec.ts
 * Purpose: Checks the 3 leasing flows (enquiry, offer, contract) — the front end has a copy in features/leasing/status.ts.
 *          Run: npm test
 */
import {
    CONTRACT_TRANSITIONS,
    contractMoveProblem,
    ENQUIRY_TRANSITIONS,
    enquiryMoveProblem,
    EXPIRABLE_OFFER_STATUSES,
    HOLDING_CONTRACT_STATUSES,
    HOLDING_OFFER_STATUSES,
    OFFER_TRANSITIONS,
    offerMoveProblem,
    OPEN_OFFER_STATUSES,
} from "./leasing-status.js";

describe("enquiry flow", () => {
    it("moves through the pipeline and back to viewing after a refused offer", () => {
        expect(enquiryMoveProblem("NEW", "VIEWING")).toBeNull();
        expect(enquiryMoveProblem("NEW", "OFFERED")).toBeNull(); // an offer without a viewing
        expect(enquiryMoveProblem("OFFERED", "VIEWING")).toBeNull();
        expect(enquiryMoveProblem("OFFERED", "WON")).toBeNull();
        expect(enquiryMoveProblem("VIEWING", "LOST")).toBeNull();
    });

    it("refuses skipping to WON and anything out of a final status", () => {
        expect(enquiryMoveProblem("NEW", "WON")).toBe('An enquiry that is "New" can\'t be set to "Won"');
        expect(enquiryMoveProblem("LOST", "NEW")).toBe("This enquiry is already lost");
        expect(ENQUIRY_TRANSITIONS.WON).toEqual([]);
    });
});

describe("offer flow", () => {
    it("goes draft → approval → accepted → contracted", () => {
        expect(offerMoveProblem("DRAFT", "PENDING_APPROVAL")).toBeNull();
        expect(offerMoveProblem("DRAFT", "APPROVED")).toBeNull(); // no approval needed
        expect(offerMoveProblem("PENDING_APPROVAL", "APPROVED")).toBeNull();
        expect(offerMoveProblem("PENDING_APPROVAL", "REJECTED")).toBeNull();
        expect(offerMoveProblem("APPROVED", "ACCEPTED")).toBeNull();
        expect(offerMoveProblem("ACCEPTED", "CONTRACTED")).toBeNull();
    });

    it("never skips the approval or accepts a rejected / expired offer", () => {
        expect(offerMoveProblem("PENDING_APPROVAL", "ACCEPTED")).toBe('An offer that is "Waiting for approval" can\'t be set to "Accepted"');
        expect(offerMoveProblem("DRAFT", "ACCEPTED")).not.toBeNull();
        expect(offerMoveProblem("REJECTED", "APPROVED")).toBe("This offer is already rejected");
        expect(offerMoveProblem("EXPIRED", "ACCEPTED")).toBe("This offer is already expired");
        expect(offerMoveProblem("ACCEPTED", "EXPIRED")).not.toBeNull(); // accepted in time → no expiry
        for (const s of ["REJECTED", "CONTRACTED", "WITHDRAWN", "EXPIRED"] as const) expect(OFFER_TRANSITIONS[s]).toEqual([]);
    });

    it("holds the unit only once submitted (not a draft)", () => {
        expect(OPEN_OFFER_STATUSES).toEqual(["DRAFT", "PENDING_APPROVAL", "APPROVED", "ACCEPTED"]);
        expect(HOLDING_OFFER_STATUSES).toEqual(["PENDING_APPROVAL", "APPROVED", "ACCEPTED"]);
        expect(EXPIRABLE_OFFER_STATUSES).toEqual(["PENDING_APPROVAL", "APPROVED"]);
    });
});

describe("contract flow", () => {
    it("goes draft → signed → active → renewed / terminated / expired", () => {
        expect(contractMoveProblem("DRAFT", "SIGNED")).toBeNull();
        expect(contractMoveProblem("SIGNED", "ACTIVE")).toBeNull();
        expect(contractMoveProblem("ACTIVE", "RENEWED")).toBeNull();
        expect(contractMoveProblem("ACTIVE", "TERMINATED")).toBeNull();
        expect(contractMoveProblem("ACTIVE", "EXPIRED")).toBeNull();
        expect(contractMoveProblem("SIGNED", "CANCELLED")).toBeNull();
    });

    it("never activates a draft or cancels an active contract", () => {
        expect(contractMoveProblem("DRAFT", "ACTIVE")).toBe('A contract that is "Draft" can\'t be set to "Active"');
        expect(contractMoveProblem("ACTIVE", "CANCELLED")).not.toBeNull(); // terminate instead
        expect(contractMoveProblem("TERMINATED", "ACTIVE")).toBe("This contract is already terminated");
        for (const s of ["RENEWED", "TERMINATED", "EXPIRED", "CANCELLED"] as const) expect(CONTRACT_TRANSITIONS[s]).toEqual([]);
        expect(HOLDING_CONTRACT_STATUSES).toEqual(["DRAFT", "SIGNED", "ACTIVE"]);
    });
});
