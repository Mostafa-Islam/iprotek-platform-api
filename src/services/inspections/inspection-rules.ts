/**
 * File: src/services/inspections/inspection-rules.ts
 * Purpose: THE rules of move-in / move-out forms (Step 43, #24), pure and unit-tested (inspection-rules.spec.ts):
 *          - needsForm: only the people who hold the unit (Unit Owner, Master Tenant) get a form, not their members
 *          - startingItems / startingKeys: a move-out form takes the checklist of the move-in form (each item linked to it, so both
 *            conditions stand side by side); without one, and for a move-in, the template of the settings
 *          - editProblem: closed = locked for good; one signature = frozen until the signatures are cleared, so nobody signs a text
 *            that changes afterwards
 *          - signProblem: everything must be checked first; one signature per party. Both → the form closes
 *          - closeUnsignedProblem: without the resident, the staff signature is still needed
 *          - damageProblem: a DAMAGED item of a CLOSED move-out form becomes a deposit deduction; of any closed form a work order
 */
export type InspectionStatusName = "OPEN" | "SIGNED" | "UNSIGNED" | "CANCELLED";
export type Party = "STAFF" | "RESIDENT";

export const FORM_TYPES: readonly string[] = ["owner", "master_tenant"];
export const needsForm = (residentType: string) => FORM_TYPES.includes(residentType);

// ---------- The checklist of a new form ----------

export type Template = { rooms: { name: string; items: string[] }[]; keys: string[] };
export type NewItem = { room: string; name: string; sortOrder: number; moveInItemId: string | null };

export function startingItems(template: Template, moveIn: { id: string; room: string; name: string }[] | null): NewItem[] {
    const source = moveIn?.length ? moveIn.map((i) => ({ room: i.room, name: i.name, moveInItemId: i.id })) : template.rooms.flatMap((r) => r.items.map((name) => ({ room: r.name, name, moveInItemId: null })));
    return source.map((i, sortOrder) => ({ ...i, sortOrder }));
}

export const startingKeys = (template: Template, moveIn: { name: string }[] | null) => (moveIn?.length ? moveIn.map((k) => k.name) : template.keys).map((name, sortOrder) => ({ name, sortOrder }));

// ---------- Locking ----------

type Form = { status: InspectionStatusName; signed: Party[] };

const CLOSED_TEXT: Record<Exclude<InspectionStatusName, "OPEN">, string> = { SIGNED: "signed by both", UNSIGNED: "closed", CANCELLED: "cancelled" };

// null = may be changed (fields, photos)
export function editProblem(f: Form): string | null {
    if (f.status !== "OPEN") return `This form is ${CLOSED_TEXT[f.status]} — it can't be changed any more`;
    return f.signed.length ? "This form already has a signature — clear the signatures to change it" : null;
}

type Checked = Form & { inspectedOn: unknown; items: { condition: string | null }[] };

// Is everything filled in?
export function missing(f: Pick<Checked, "inspectedOn" | "items">): string | null {
    if (!f.inspectedOn) return "Enter the inspection date first";
    const open = f.items.filter((i) => !i.condition).length;
    if (open) return `Check every item first (${open} left)`;
    return f.items.length ? null : "The checklist is empty";
}

export function signProblem(f: Checked, party: Party): string | null {
    if (f.status !== "OPEN") return editProblem(f);
    if (f.signed.includes(party)) return party === "STAFF" ? "The staff member already signed" : "The resident already signed";
    return missing(f);
}

export const closesForm = (signed: Party[], party: Party) => new Set([...signed, party]).size === 2;

export function closeUnsignedProblem(f: Checked): string | null {
    if (f.status !== "OPEN") return editProblem(f);
    if (f.signed.includes("RESIDENT")) return "The resident signed — the staff member only has to sign";
    if (!f.signed.includes("STAFF")) return "The staff member signs first";
    return missing(f);
}

// ---------- Damages ----------

export type DamageUse = "deduction" | "work-order";

export function damageProblem(form: { kind: "MOVE_IN" | "MOVE_OUT"; status: InspectionStatusName }, item: { condition: string | null; workOrderId: string | null; depositClaimId: string | null }, use: DamageUse): string | null {
    if (form.status !== "SIGNED" && form.status !== "UNSIGNED") return "Finish the form first — damages are used after it is signed";
    if (item.condition !== "DAMAGED") return "This item isn't damaged";
    if (use === "work-order") return item.workOrderId ? "This item already has a work order" : null;
    if (form.kind !== "MOVE_OUT") return "Only damages of a move-out form can be deducted from the deposit";
    return item.depositClaimId ? "This item was already sent as a deposit deduction" : null;
}

// Worse than at the move-in? (the form marks these lines)
const RANK: Record<string, number> = { GOOD: 0, FAIR: 1, DAMAGED: 2 };
export const isWorse = (before: string | null | undefined, now: string | null) => !!before && !!now && RANK[now] > RANK[before];
