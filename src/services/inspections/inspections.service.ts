/**
 * File: src/services/inspections/inspections.service.ts
 * Purpose: Move-in / move-out forms (Step 43, #24). Rules: inspection-rules.ts.
 *          - onStay(): core ResidentsService announces a move (StayEventRegistry) → the form of a Unit Owner / Master Tenant is made in
 *            the SAME transaction: if it can't be made, the move fails too. A form the office made before stays as it is. Nothing
 *            for members, bulk imports and companies without the module
 *          - the office (inspections.*, scope: assigned = my buildings, own = forms I made): make one by hand, fill it in, photos
 *          - signing: the form row is locked, the first signature freezes it, the second one closes it for good and makes the PDF
 *            (in the same transaction); an approver may close it without the resident, with a reason
 *          - damages of a closed form → a proposed deposit deduction / a work order, through the core ModuleLinks
 *          - photos, signatures and PDFs are personal data: only through these routes; opening a PDF writes a DOWNLOAD audit row
 *          - residents (my-inspections.view): their own closed forms
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, type OnModuleInit } from "@nestjs/common";
import type { AuditChanges } from "../../audit/audit-redact.js";
import { AuditService } from "../../audit/audit.service.js";
import { AUDIT_ENTITY, SYSTEM_ACTOR } from "../../audit/audit.types.js";
import { actorCan, allowsBuilding, DataScopeService, type Actor } from "../../auth/data-scope.js";
import { nextCode } from "../../common/codes.js";
import { printableName } from "../../common/pdf/pdf.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { checkUploads, withSavedUploads, type UploadedFile } from "../../common/storage/uploads.js";
import { EmailService } from "../../email/email.service.js";
import { inspectionFormEmail } from "../../email/templates/inspection-form.js";
import type { AuditAction, InspectionKind, Prisma, ResidentStay } from "../../generated/prisma/client.js";
import { ModuleLinks } from "../../module-links/module-links.js";
import { PrismaService } from "../../prisma/prisma.service.js";
import { StayEventRegistry, type StayEvent } from "../../residents/stay-events.js";
import { CompanyLogoService } from "../../settings/company-logo.service.js";
import { SettingsService } from "../../settings/settings.service.js";
import { SubscriptionsService } from "../../subscriptions/subscriptions.service.js";
import { inspectionListWhere, inspectionScope, plain, residentHome, serviceClock, toDateCol, toNum } from "../service-scope.js";
import { closesForm, closeUnsignedProblem, damageProblem, editProblem, FORM_TYPES, needsForm, signProblem, startingItems, startingKeys, type DamageUse, type Party, type Template } from "./inspection-rules.js";
import { renderInspection, type InspectionPdfData } from "./inspection-pdf.js";
import {
    MAX_FORM_PHOTO_BYTES,
    MAX_FORM_PHOTOS,
    MAX_SIGNATURE_BYTES,
    type CancelInspectionDto,
    type CloseUnsignedDto,
    type DamageWorkOrderDto,
    type DeductionDto,
    type InspectionFilterDto,
    type InspectionFormDto,
    type NewInspectionDto,
    type PhotoTargetDto,
    type SignatureDto,
} from "./inspection.schema.js";

type Tx = Prisma.TransactionClient;

const LIST_LIMIT = 500;
const PDF_MIME = "application/pdf";
// Signing also prints the PDF inside the transaction
const SIGN_TIMEOUT = { timeout: 20_000 };

const ROW_SELECT = {
    id: true,
    code: true,
    kind: true,
    status: true,
    residentName: true,
    inspectedOn: true,
    closedAt: true,
    createdAt: true,
    unitId: true,
    building: { select: { id: true, name: true } },
    unit: { select: { number: true } },
    stay: { select: { movedInOn: true, movedOutOn: true } },
    signatures: { select: { party: true } },
    _count: { select: { items: { where: { condition: "DAMAGED" } } } },
} satisfies Prisma.InspectionSelect;

const toRow = ({ building, unit, stay, signatures, _count, inspectedOn, ...r }: Prisma.InspectionGetPayload<{ select: typeof ROW_SELECT }>) => ({
    ...r,
    inspectedOn: plain(inspectedOn),
    buildingId: building.id,
    buildingName: building.name,
    unitNumber: unit.number,
    movedInOn: plain(stay.movedInOn)!,
    movedOutOn: plain(stay.movedOutOn),
    signedBy: signatures.map((s) => s.party),
    damagedCount: _count.items,
});

// Everything on the form (detail + PDF). Also used inside a transaction → one query after the other, never two relations in one read
async function readFull(db: Tx | PrismaService, id: string) {
    const form = await db.inspection.findUniqueOrThrow({ where: { id } });
    const building = await db.building.findUniqueOrThrow({ where: { id: form.buildingId }, select: { name: true, nameAr: true } });
    const unit = await db.unit.findUniqueOrThrow({ where: { id: form.unitId }, select: { number: true } });
    const stay = await db.residentStay.findUniqueOrThrow({ where: { id: form.stayId }, select: { movedInOn: true, movedOutOn: true } });
    const resident = form.residentId ? await db.resident.findUnique({ where: { id: form.residentId }, select: { email: true } }) : null;
    const photos = await db.inspectionPhoto.findMany({ where: { inspectionId: id }, orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, itemId: true, meterId: true } });
    const items = await db.inspectionItem.findMany({ where: { inspectionId: id }, orderBy: { sortOrder: "asc" }, include: { moveInItem: { select: { condition: true, note: true } } } });
    const meters = await db.inspectionMeter.findMany({ where: { inspectionId: id }, orderBy: { type: "asc" } });
    const keys = await db.inspectionKey.findMany({ where: { inspectionId: id }, orderBy: { sortOrder: "asc" } });
    const signatures = await db.inspectionSignature.findMany({ where: { inspectionId: id } });
    const photosOf = (key: "itemId" | "meterId", value: string) => photos.filter((p) => p[key] === value).map((p) => ({ id: p.id, fileName: p.fileName }));
    return { ...form, building, unit, stay, resident, items: items.map((i) => ({ ...i, photos: photosOf("itemId", i.id) })), meters: meters.map((m) => ({ ...m, photos: photosOf("meterId", m.id) })), keys, signatures };
}
type Full = Awaited<ReturnType<typeof readFull>>;

@Injectable()
export class InspectionsService implements OnModuleInit {
    constructor(
        private readonly prisma: PrismaService,
        private readonly scopes: DataScopeService,
        private readonly audit: AuditService,
        private readonly settings: SettingsService,
        private readonly subscriptions: SubscriptionsService,
        private readonly storage: StorageService,
        private readonly logos: CompanyLogoService,
        private readonly email: EmailService,
        private readonly links: ModuleLinks, // core: deposit deductions (leasing), work orders (maintenance)
        private readonly stays: StayEventRegistry, // core: moves
    ) { }

    onModuleInit() {
        this.stays.register((tx, event) => this.onStay(tx, event));
    }

    // ---------- Moves ----------

    // Inside the move's transaction: an error here stops the move
    async onStay(tx: Tx, { kind, companyCode, stay, bulk }: StayEvent) {
        if (bulk || !needsForm(stay.type) || !(await this.subscriptions.hasModule(companyCode, "services"))) return;
        await this.make(tx, companyCode, stay, kind === "moved-in" ? "MOVE_IN" : "MOVE_OUT", null);
    }

    // The form of a stay; null = it has one already
    private async make(tx: Tx, companyCode: string, stay: ResidentStay, kind: InspectionKind, actor: Actor | null) {
        // Codes and "one per stay" are safe behind this lock (NO KEY: other inserts of the company don't wait for it)
        await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${stay.companyId} FOR NO KEY UPDATE`;
        const existing = await tx.inspection.count({ where: { stayId: stay.id, kind, cancelledAt: null } });
        if (existing) return null;

        const template: Template = await this.settings.getSetting(companyCode, "inspections");
        const moveIn =
            kind === "MOVE_OUT"
                ? await tx.inspection.findFirst({ where: { stayId: stay.id, kind: "MOVE_IN", cancelledAt: null }, select: { id: true } })
                : null;
        const moveInItems = moveIn ? await tx.inspectionItem.findMany({ where: { inspectionId: moveIn.id }, orderBy: { sortOrder: "asc" }, select: { id: true, room: true, name: true } }) : null;
        const moveInKeys = moveIn ? await tx.inspectionKey.findMany({ where: { inspectionId: moveIn.id }, orderBy: { sortOrder: "asc" }, select: { name: true } }) : null;
        const moveInMeters = moveIn ? await tx.inspectionMeter.findMany({ where: { inspectionId: moveIn.id }, select: { type: true, meterNumber: true } }) : [];

        const [last] = await tx.$queryRaw<{ n: number | null }[]>`SELECT max(CAST(substring("code" from 5) AS integer)) AS n FROM "Inspection" WHERE "companyId" = ${stay.companyId}`;
        const form = await tx.inspection.create({
            data: {
                companyId: stay.companyId,
                code: nextCode("INS-", 6, last?.n ? [`INS-${last.n}`] : []),
                kind,
                stayId: stay.id,
                buildingId: stay.buildingId,
                unitId: stay.unitId,
                residentId: stay.residentId,
                residentName: stay.residentName,
                createdById: actor?.userId ?? null,
                createdByName: actor?.name ?? SYSTEM_ACTOR.name,
            },
            select: { id: true, code: true, buildingId: true, unitId: true },
        });
        const own = { companyId: stay.companyId, inspectionId: form.id };
        await tx.inspectionItem.createMany({ data: startingItems(template, moveInItems).map((i) => ({ ...own, ...i })) });
        await tx.inspectionKey.createMany({ data: startingKeys(template, moveInKeys).map((k) => ({ ...own, ...k })) });
        await tx.inspectionMeter.createMany({ data: (["ELECTRICITY", "WATER"] as const).map((type) => ({ ...own, type, meterNumber: moveInMeters.find((m) => m.type === type)?.meterNumber ?? null })) });
        await this.log(tx, form, "CREATE", `${kind === "MOVE_IN" ? "Move-in" : "Move-out"} form ${form.code} made for ${stay.residentName}`);
        return form;
    }

    // ---------- Office: read ----------

    async findAll(companyCode: string, userId: string, filter: InspectionFilterDto) {
        const actor = await this.scopes.actor(userId);
        const base: Prisma.InspectionWhereInput[] = [{ company: { code: companyCode } }, inspectionScope(actor.scope)];
        const count = (f: Partial<InspectionFilterDto>) => this.prisma.inspection.count({ where: { AND: [...base, ...inspectionListWhere(f)] } });
        const [rows, openIn, openOut, signed, unsigned] = await Promise.all([
            this.prisma.inspection.findMany({ where: { AND: [...base, ...inspectionListWhere(filter)] }, orderBy: [{ createdAt: "desc" }, { code: "desc" }], take: LIST_LIMIT, select: ROW_SELECT }),
            count({ status: "OPEN", kind: "MOVE_IN" }),
            count({ status: "OPEN", kind: "MOVE_OUT" }),
            count({ status: "SIGNED" }),
            count({ status: "UNSIGNED" }),
        ]);
        return { rows: rows.map(toRow), counts: { openMoveIn: openIn, openMoveOut: openOut, signed, unsigned }, truncated: rows.length === LIST_LIMIT };
    }

    // Stays that may get a form by hand: open ones, and those closed in the last 60 days (Unit Owners / Master Tenants)
    async formOptions(companyCode: string, userId: string) {
        const { scope } = await this.scopes.actor(userId);
        const since = new Date(Date.now() - 60 * 86_400_000);
        const stays = await this.prisma.residentStay.findMany({
            where: { company: { code: companyCode }, type: { in: FORM_TYPES as ResidentStay["type"][] }, ...(scope.kind === "assigned" ? { buildingId: { in: scope.buildingIds } } : {}), OR: [{ movedOutOn: null }, { movedOutOn: { gte: since } }] },
            orderBy: [{ building: { name: "asc" } }, { unit: { number: "asc" } }],
            select: { id: true, residentName: true, movedInOn: true, movedOutOn: true, unit: { select: { number: true } }, building: { select: { name: true } }, inspections: { where: { cancelledAt: null }, select: { kind: true } } },
        });
        return stays
            .map((s) => ({ id: s.id, residentName: s.residentName, unitNumber: s.unit.number, buildingName: s.building.name, movedInOn: plain(s.movedInOn)!, movedOutOn: plain(s.movedOutOn), has: s.inspections.map((i) => i.kind) }))
            .filter((s) => s.has.length < 2);
    }

    async findOne(companyCode: string, userId: string, id: string) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const form = await readFull(this.prisma, id);
        const moveIn = await this.moveInOf(this.prisma, form);
        const [leasing, maintenance] = await Promise.all([this.links.get("leasing", companyCode), this.links.get("maintenance", companyCode)]);
        const closed = form.status === "SIGNED" || form.status === "UNSIGNED";
        const canOrder = closed && maintenance !== null && actorCan(actor, "work-orders.create");
        const signed = form.signatures.map((s) => s.party);
        return {
            id: form.id,
            code: form.code,
            kind: form.kind,
            status: form.status,
            buildingId: form.buildingId,
            buildingName: form.building.name,
            unitId: form.unitId,
            unitNumber: form.unit.number,
            residentName: form.residentName,
            movedInOn: plain(form.stay.movedInOn)!,
            movedOutOn: plain(form.stay.movedOutOn),
            inspectedOn: plain(form.inspectedOn),
            notes: form.notes,
            closedAt: form.closedAt,
            closedByName: form.closedByName,
            closeReason: form.closeReason,
            cancelledAt: form.cancelledAt,
            cancelReason: form.cancelReason,
            hasPdf: !!form.pdfStored,
            moveIn: moveIn && { id: moveIn.id, code: moveIn.code, status: moveIn.status },
            editProblem: editProblem({ status: form.status, signed }),
            items: form.items.map(({ companyId: _c, inspectionId: _i, moveInItem, claimAmount, ...i }) => ({ ...i, claimAmount: toNum(claimAmount), before: moveInItem })),
            meters: form.meters.map((m) => ({ id: m.id, type: m.type, meterNumber: m.meterNumber, reading: toNum(m.reading), photos: m.photos, before: toNum(moveIn?.meters.find((x) => x.type === m.type)?.reading) })),
            keys: form.keys.map((k) => ({ id: k.id, name: k.name, count: k.count, before: moveIn?.keys.find((x) => x.name === k.name)?.count ?? null })),
            signatures: form.signatures.map((s) => ({ party: s.party, name: s.name, signedAt: s.signedAt, recordedByName: s.recordedByName })),
            canDeduct: closed && form.kind === "MOVE_OUT" && leasing !== null,
            canOrder,
            workOrderCategories: canOrder ? await maintenance.workOrderCategories(companyCode) : [],
        };
    }

    // ---------- Office: write ----------

    async create(companyCode: string, userId: string, dto: NewInspectionDto) {
        const actor = await this.scopes.actor(userId);
        const stay = await this.prisma.residentStay.findFirst({ where: { id: dto.stayId, company: { code: companyCode } } });
        if (!stay || !allowsBuilding(actor.scope, stay.buildingId)) throw new BadRequestException("Choose a resident of the list");
        if (!needsForm(stay.type)) throw new BadRequestException("Forms are for Unit Owners and Master Tenants");
        const form = await this.prisma.$transaction((tx) => this.make(tx, companyCode, stay, dto.kind, actor));
        if (!form) throw new ConflictException(`${stay.residentName} already has this form`);
        return { id: form.id, code: form.code };
    }

    // The whole form; nothing can be saved once someone signed
    async save(companyCode: string, userId: string, id: string, dto: InspectionFormDto) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const { today } = await serviceClock(this.settings, companyCode);
        if (dto.inspectedOn && dto.inspectedOn > today) throw new BadRequestException("The inspection date can't be in the future");
        const gone = await this.prisma.$transaction(async (tx) => {
            const form = await this.lockOpen(tx, id);
            const own = { companyId: form.companyId, inspectionId: id };
            const items = await tx.inspectionItem.findMany({ where: { inspectionId: id }, select: { id: true } });
            const kept = new Set(dto.items.flatMap((i) => (i.id ? [i.id] : [])));
            if ([...kept].some((x) => !items.some((i) => i.id === x))) throw new ConflictException("This form was changed meanwhile — reload the page");

            // Removed lines: their photos go too (the files after the commit)
            const removed = items.filter((i) => !kept.has(i.id)).map((i) => i.id);
            const photos = removed.length ? await tx.inspectionPhoto.findMany({ where: { itemId: { in: removed } }, select: { storedName: true } }) : [];
            if (removed.length) await tx.inspectionItem.deleteMany({ where: { id: { in: removed } } });
            for (const [sortOrder, i] of dto.items.entries()) {
                const data = { room: i.room, name: i.name, condition: i.condition ?? null, note: i.note || null, sortOrder };
                if (i.id) await tx.inspectionItem.update({ where: { id: i.id }, data });
                else await tx.inspectionItem.create({ data: { ...own, ...data } });
            }
            for (const m of dto.meters) await tx.inspectionMeter.updateMany({ where: { inspectionId: id, type: m.type }, data: { meterNumber: m.meterNumber || null, reading: m.reading ?? null } });
            await tx.inspectionKey.deleteMany({ where: { inspectionId: id } });
            await tx.inspectionKey.createMany({ data: dto.keys.map((k, sortOrder) => ({ ...own, name: k.name, count: k.count ?? null, sortOrder })) });
            await tx.inspection.update({ where: { id }, data: { inspectedOn: dto.inspectedOn ? toDateCol(dto.inspectedOn) : null, notes: dto.notes || null } });
            const damaged = dto.items.filter((i) => i.condition === "DAMAGED").length;
            await this.log(tx, form, "UPDATE", `${form.code}: saved (${dto.items.filter((i) => i.condition).length} of ${dto.items.length} items checked, ${damaged} damaged)`);
            return photos.map((p) => p.storedName);
        });
        await this.storage.removeQuietly(gone);
        return { ok: true };
    }

    async cancel(companyCode: string, userId: string, id: string, dto: CancelInspectionDto) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        await this.prisma.$transaction(async (tx) => {
            const form = await this.lock(tx, id);
            if (form.status !== "OPEN") throw new ConflictException(editProblem({ status: form.status, signed: [] })!);
            await tx.inspection.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: dto.reason } });
            await this.log(tx, form, "STATUS_CHANGE", `${form.code}: cancelled — ${dto.reason}`, { status: { from: "OPEN", to: "CANCELLED" } });
        });
        return { ok: true };
    }

    // ---------- Photos ----------

    async addPhotos(companyCode: string, userId: string, id: string, target: PhotoTargetDto, files: UploadedFile[]) {
        const actor = await this.scopes.actor(userId);
        const visible = await this.findVisible(companyCode, actor, id);
        const existing = await this.prisma.inspectionPhoto.count({ where: { inspectionId: id } });
        const checked = checkUploads(files, { accepted: ["image"], maxBytes: { image: MAX_FORM_PHOTO_BYTES }, maxCount: MAX_FORM_PHOTOS, existing, noun: "photo", countLabel: "photos per form" });
        await withSavedUploads(this.storage, `inspections/${visible.companyId}`, checked, (stored) =>
            this.prisma.$transaction(async (tx) => {
                const form = await this.lockOpen(tx, id);
                const found = target.itemId ? await tx.inspectionItem.count({ where: { id: target.itemId, inspectionId: id } }) : await tx.inspectionMeter.count({ where: { id: target.meterId, inspectionId: id } });
                if (!found) throw new BadRequestException("This line isn't on the form any more — reload the page");
                await tx.inspectionPhoto.createMany({
                    data: checked.map(({ file, type, fileName }, i) => ({ companyId: form.companyId, inspectionId: id, itemId: target.itemId ?? null, meterId: target.meterId ?? null, fileName, storedName: stored[i], mimeType: type.mime, size: file.size, uploadedById: actor.userId, uploadedByName: actor.name })),
                });
                await this.log(tx, form, "UPDATE", `${form.code}: added ${checked.length} photo(s)`);
            }),
        );
        return { ok: true, count: checked.length };
    }

    async removePhoto(companyCode: string, userId: string, id: string, photoId: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const stored = await this.prisma.$transaction(async (tx) => {
            const form = await this.lockOpen(tx, id);
            const photo = await tx.inspectionPhoto.findFirst({ where: { id: photoId, inspectionId: id } });
            if (!photo) throw new NotFoundException("Photo not found");
            await tx.inspectionPhoto.delete({ where: { id: photoId } });
            await this.log(tx, form, "UPDATE", `${form.code}: removed a photo`);
            return photo.storedName;
        });
        await this.storage.removeQuietly([stored]);
        return { ok: true };
    }

    async readPhoto(companyCode: string, userId: string, id: string, photoId: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const photo = await this.prisma.inspectionPhoto.findFirst({ where: { id: photoId, inspectionId: id } });
        if (!photo) throw new NotFoundException("Photo not found");
        return { bytes: await this.storage.read(photo.storedName), mimeType: photo.mimeType, fileName: photo.fileName };
    }

    // ---------- Signatures ----------

    // One drawn signature (PNG). The second party closes the form: locked, PDF, optional email to the resident
    async sign(companyCode: string, userId: string, id: string, dto: SignatureDto, file: UploadedFile | undefined) {
        const actor = await this.scopes.actor(userId);
        const visible = await this.findVisible(companyCode, actor, id);
        const checked = checkUploads(file ? [file] : undefined, { accepted: ["image"], maxBytes: { image: MAX_SIGNATURE_BYTES }, maxCount: 1, existing: 0, noun: "photo", countLabel: "signature" });
        if (checked[0].type.ext !== "png") throw new BadRequestException("The signature must be a PNG image");
        const print = await this.printContext(companyCode);

        return withSavedUploads(this.storage, `inspections/${visible.companyId}`, checked, ([storedName]) =>
            this.withPdfCleanUp((keep) =>
                this.prisma.$transaction(async (tx) => {
                    await this.lock(tx, id);
                    const form = await readFull(tx, id);
                    const signed = form.signatures.map((s) => s.party);
                    const problem = signProblem({ ...form, signed }, dto.party);
                    if (problem) throw new ConflictException(problem);
                    const signature = await tx.inspectionSignature.create({ data: { companyId: form.companyId, inspectionId: id, party: dto.party, name: dto.name, storedName, recordedById: actor.userId, recordedByName: actor.name } });
                    const closes = closesForm(signed, dto.party);
                    const who = dto.party === "STAFF" ? "staff member" : "resident";
                    if (closes) await this.close(tx, { ...form, signatures: [...form.signatures, signature] }, "SIGNED", actor, null, print, keep);
                    await this.log(tx, form, closes ? "STATUS_CHANGE" : "UPDATE", `${form.code}: signed by the ${who} ${dto.name}${closes ? " — closed" : ""}`, closes ? { status: { from: "OPEN", to: "SIGNED" } } : undefined);
                    return { ok: true, closed: closes };
                }, SIGN_TIMEOUT),
            ),
        );
    }

    // Back to editing: removes the signature(s) of an open form
    async clearSignatures(companyCode: string, userId: string, id: string) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const stored = await this.prisma.$transaction(async (tx) => {
            const form = await this.lock(tx, id);
            if (form.status !== "OPEN") throw new ConflictException(editProblem({ status: form.status, signed: [] })!);
            const rows = await tx.inspectionSignature.findMany({ where: { inspectionId: id } });
            if (rows.length === 0) return [];
            await tx.inspectionSignature.deleteMany({ where: { inspectionId: id } });
            await this.log(tx, form, "UPDATE", `${form.code}: cleared the signature of ${rows.map((r) => r.name).join(" and ")}`);
            return rows.map((r) => r.storedName);
        });
        await this.storage.removeQuietly(stored);
        return { ok: true };
    }

    // The resident is absent or refuses (inspections.approve)
    async closeUnsigned(companyCode: string, userId: string, id: string, dto: CloseUnsignedDto) {
        const actor = await this.scopes.actor(userId);
        await this.findVisible(companyCode, actor, id);
        const print = await this.printContext(companyCode);
        return this.withPdfCleanUp((keep) =>
            this.prisma.$transaction(async (tx) => {
                await this.lock(tx, id);
                const form = await readFull(tx, id);
                const problem = closeUnsignedProblem({ ...form, signed: form.signatures.map((s) => s.party) });
                if (problem) throw new ConflictException(problem);
                await this.close(tx, form, "UNSIGNED", actor, dto.reason, print, keep);
                await this.log(tx, form, "STATUS_CHANGE", `${form.code}: closed without the resident's signature — ${dto.reason}`, { status: { from: "OPEN", to: "UNSIGNED" } });
                return { ok: true };
            }, SIGN_TIMEOUT),
        );
    }

    async readSignature(companyCode: string, userId: string, id: string, party: Party) {
        await this.findVisible(companyCode, await this.scopes.actor(userId), id);
        const s = await this.prisma.inspectionSignature.findUnique({ where: { inspectionId_party: { inspectionId: id, party } } });
        if (!s) throw new NotFoundException("Signature not found");
        return { bytes: await this.storage.read(s.storedName), mimeType: "image/png", fileName: `signature-${party.toLowerCase()}.png` };
    }

    async readPdf(companyCode: string, userId: string, id: string) {
        return this.openPdf(await this.findVisible(companyCode, await this.scopes.actor(userId), id));
    }

    // ---------- Damages ----------

    async proposeDeduction(companyCode: string, userId: string, id: string, itemId: string, dto: DeductionDto) {
        const { actor, form, item } = await this.findDamage(companyCode, userId, id, itemId, "deduction");
        const leasing = await this.links.get("leasing", companyCode);
        if (!leasing) throw new ConflictException("Your company doesn't have Leasing & Contracts — there is no deposit to deduct from");
        const contractCode = await this.prisma.$transaction(async (tx) => {
            await this.lock(tx, id); // a second click waits, then sees the claim
            const now = await tx.inspectionItem.findUniqueOrThrow({ where: { id: itemId } });
            const problem = damageProblem(form, now, "deduction");
            if (problem) throw new ConflictException(problem);
            const claim = await leasing.proposeDeduction(tx, {
                companyId: form.companyId,
                unitId: form.unitId,
                residentId: form.residentId,
                sourceType: "inspection-item",
                sourceId: itemId,
                sourceCode: form.code,
                reason: dto.reason,
                amount: dto.amount,
                by: { userId: actor.userId, name: actor.name },
            });
            await tx.inspectionItem.update({ where: { id: itemId }, data: { depositClaimId: claim.id, claimAmount: dto.amount } });
            await this.log(tx, form, "UPDATE", `${form.code}: ${item.room} — ${item.name} sent as a deposit deduction to ${claim.contractCode}`);
            return claim.contractCode;
        });
        return { ok: true, contractCode };
    }

    async createWorkOrder(companyCode: string, userId: string, id: string, itemId: string, dto: DamageWorkOrderDto) {
        const { form, item } = await this.findDamage(companyCode, userId, id, itemId, "work-order");
        const maintenance = await this.links.get("maintenance", companyCode);
        if (!maintenance) throw new ConflictException("Your company doesn't have Asset & Maintenance");
        const unit = await this.prisma.unit.findUniqueOrThrow({ where: { id: form.unitId }, select: { levelId: true } });
        const created = await maintenance.createWorkOrder(
            companyCode,
            userId,
            { title: dto.title, description: dto.description || null, categoryId: dto.categoryId ?? null, priority: dto.priority ?? null, buildingId: form.buildingId, levelId: unit.levelId, unitId: form.unitId },
            async (tx, wo) => {
                // Conditional: two clicks make one work order (the second transaction rolls back)
                const linked = await tx.inspectionItem.updateMany({ where: { id: itemId, workOrderId: null }, data: { workOrderId: wo.id, workOrderCode: wo.code } });
                if (linked.count === 0) throw new ConflictException("This item already has a work order");
                await this.log(tx, form, "UPDATE", `${form.code}: ${item.room} — ${item.name} sent as work order ${wo.code}`);
            },
        );
        return { ok: true, workOrderId: created.id, woNumber: created.code };
    }

    // ---------- Resident (my-inspections.view) ----------

    async mine(companyCode: string, userId: string) {
        const me = await residentHome(this.prisma, companyCode, userId);
        if (!me) return { resident: false, forms: [] };
        const rows = await this.prisma.inspection.findMany({ where: { companyId: me.companyId, residentId: me.residentId, pdfStored: { not: null } }, orderBy: { closedAt: "desc" }, select: ROW_SELECT });
        return { resident: true, forms: rows.map(toRow).map(({ id, code, kind, status, inspectedOn, closedAt, buildingName, unitNumber }) => ({ id, code, kind, status, inspectedOn, closedAt, buildingName, unitNumber })) };
    }

    async readMyPdf(companyCode: string, userId: string, id: string) {
        const me = await residentHome(this.prisma, companyCode, userId);
        const form = me && (await this.prisma.inspection.findFirst({ where: { id, companyId: me.companyId, residentId: me.residentId } }));
        if (!form) throw new NotFoundException("Form not found");
        return this.openPdf(form);
    }

    // ---------- Dashboard ----------

    async openForms(companyCode: string, actor: Actor, take: number) {
        const where = { AND: [{ company: { code: companyCode } }, inspectionScope(actor.scope), ...inspectionListWhere({ status: "OPEN" })] };
        const [total, rows] = await Promise.all([this.prisma.inspection.count({ where }), this.prisma.inspection.findMany({ where, orderBy: { createdAt: "asc" }, take, select: ROW_SELECT })]);
        return { total, rows: rows.map(toRow) };
    }

    // ---------- Closing (inside the caller's transaction) ----------

    private async close(tx: Tx, form: Full, status: "SIGNED" | "UNSIGNED", actor: Actor, reason: string | null, print: PrintContext, keep: (stored: string) => void) {
        const pdf = await renderInspection(await this.pdfData(tx, form, reason, print));
        const pdfStored = await this.storage.save(`inspections/${form.companyId}`, pdf, "pdf");
        keep(pdfStored);
        await tx.inspection.update({ where: { id: form.id }, data: { status, closedAt: new Date(), closedById: actor.userId, closedByName: actor.name, closeReason: reason, pdfStored } });

        // The moved-out resident has no login any more: the PDF by email (setting, off by default). The caller writes the audit row
        const to = form.resident?.email;
        if (!print.emailSignedForm || !to || !this.email.enabled) return;
        const text = inspectionFormEmail({ company: print.company.name, phone: print.company.phone, residentName: form.residentName, kind: form.kind, code: form.code, place: `${form.building.name} · ${form.unit.number}` });
        await this.email.queueMany(tx, [
            {
                companyId: form.companyId,
                buildingId: form.buildingId,
                type: "inspection-form",
                to,
                ...text,
                attachments: [{ storedName: pdfStored, fileName: `${form.code}.pdf`, contentType: PDF_MIME }],
                related: { type: "inspection", id: form.id },
                dedupeKey: `inspection:${form.id}`,
                createdBy: { id: actor.userId, name: actor.name },
            },
        ]);
    }

    private async pdfData(tx: Tx, form: Full, closeReason: string | null, print: PrintContext): Promise<InspectionPdfData> {
        const moveIn = form.kind === "MOVE_OUT" ? await this.moveInOf(tx, form) : null;
        const signature = async (party: Party) => {
            const s = form.signatures.find((x) => x.party === party);
            return s ? { name: printableName([s.name], party === "STAFF" ? "Staff member" : `Unit ${form.unit.number}`), image: `data:image/png;base64,${(await this.storage.read(s.storedName)).toString("base64")}`, signedAt: print.instant(s.signedAt) } : null;
        };
        return {
            logo: print.logo,
            company: print.company,
            code: form.code,
            kind: form.kind,
            building: printableName([form.building.name, form.building.nameAr], "Building"),
            unit: form.unit.number,
            resident: printableName([form.residentName], `Unit ${form.unit.number}`),
            inspectedOn: plain(form.inspectedOn)!,
            movedInOn: plain(form.stay.movedInOn)!,
            movedOutOn: plain(form.stay.movedOutOn),
            notes: form.notes,
            hasMoveIn: !!moveIn,
            items: form.items.map((i) => ({ room: i.room, name: i.name, before: i.moveInItem?.condition ?? null, condition: i.condition, note: i.note, photos: i.photos.length })),
            meters: form.meters.map((m) => ({ type: m.type, meterNumber: m.meterNumber, before: toNum(moveIn?.meters.find((x) => x.type === m.type)?.reading), reading: toNum(m.reading), photos: m.photos.length })),
            keys: form.keys.map((k) => ({ name: k.name, before: moveIn?.keys.find((x) => x.name === k.name)?.count ?? null, count: k.count })),
            staff: await signature("STAFF"),
            residentSignature: await signature("RESIDENT"),
            closeReason,
        };
    }

    // What the PDF needs from outside the transaction
    private async printContext(companyCode: string): Promise<PrintContext> {
        const company = await this.prisma.company.findUniqueOrThrow({ where: { code: companyCode }, select: { name: true, nameAr: true, phone: true } });
        const general = await this.settings.getSetting(companyCode, "general");
        const { emailSignedForm } = await this.settings.getSetting(companyCode, "inspections");
        return {
            logo: await this.logos.dataUrl(companyCode),
            company: { name: printableName([general.companyDisplayName, company.name, company.nameAr], companyCode), phone: company.phone },
            emailSignedForm,
            instant: (d) => new Intl.DateTimeFormat("en-GB", { timeZone: general.timezone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d),
        };
    }

    // Runs the work; a PDF saved for a transaction that fails is removed again
    private async withPdfCleanUp<T>(work: (keep: (stored: string) => void) => Promise<T>): Promise<T> {
        const saved: string[] = [];
        try {
            return await work((stored) => saved.push(stored));
        } catch (e) {
            await this.storage.removeQuietly(saved);
            throw e;
        }
    }

    // ---------- Private ----------

    private async openPdf(form: { id: string; code: string; buildingId: string; unitId: string; pdfStored: string | null }) {
        if (!form.pdfStored) throw new NotFoundException("This form has no PDF yet — it is made when the form is signed");
        const bytes = await this.storage.read(form.pdfStored);
        await this.log(this.prisma, form, "DOWNLOAD", `Opened the PDF of ${form.code}`);
        return { bytes, mimeType: PDF_MIME, fileName: `${form.code}.pdf` };
    }

    // The move-in form of the same stay (a move-out form shows it beside)
    private async moveInOf(db: Tx | PrismaService, form: { kind: InspectionKind; stayId: string }) {
        if (form.kind !== "MOVE_OUT") return null;
        const moveIn = await db.inspection.findFirst({ where: { stayId: form.stayId, kind: "MOVE_IN", cancelledAt: null }, select: { id: true, code: true, status: true } });
        if (!moveIn) return null;
        const meters = await db.inspectionMeter.findMany({ where: { inspectionId: moveIn.id }, select: { type: true, reading: true } });
        const keys = await db.inspectionKey.findMany({ where: { inspectionId: moveIn.id }, select: { name: true, count: true } });
        return { ...moveIn, meters, keys };
    }

    private async findVisible(companyCode: string, actor: Actor, id: string) {
        const form = await this.prisma.inspection.findFirst({ where: { AND: [{ id, company: { code: companyCode } }, inspectionScope(actor.scope)] } });
        if (!form) throw new NotFoundException("Form not found");
        return form;
    }

    private async findDamage(companyCode: string, userId: string, id: string, itemId: string, use: DamageUse) {
        const actor = await this.scopes.actor(userId);
        const form = await this.findVisible(companyCode, actor, id);
        const item = await this.prisma.inspectionItem.findFirst({ where: { id: itemId, inspectionId: id } });
        if (!item) throw new NotFoundException("Item not found");
        if (use === "work-order" && !actorCan(actor, "work-orders.create")) throw new ForbiddenException("This needs the work-orders.create permission");
        const problem = damageProblem(form, item, use);
        if (problem) throw new ConflictException(problem);
        return { actor, form, item };
    }

    // Locks the form until the transaction ends and reads it again
    private async lock(tx: Tx, id: string) {
        await tx.$queryRaw`SELECT id FROM "Inspection" WHERE id = ${id} FOR UPDATE`;
        return tx.inspection.findUniqueOrThrow({ where: { id } });
    }

    // … and only when it may still be changed (409)
    private async lockOpen(tx: Tx, id: string) {
        const form = await this.lock(tx, id);
        const signatures = await tx.inspectionSignature.findMany({ where: { inspectionId: id }, select: { party: true } });
        const problem = editProblem({ status: form.status, signed: signatures.map((s) => s.party) });
        if (problem) throw new ConflictException(problem);
        return form;
    }

    private log(db: Tx | PrismaService, form: { id: string; code: string; buildingId: string; unitId: string }, action: AuditAction, summary: string, changes?: AuditChanges) {
        return this.audit.log(db, { action, entityType: AUDIT_ENTITY.inspection, entityId: form.id, entityCode: form.code, summary, changes, places: [{ buildingId: form.buildingId, unitId: form.unitId }] });
    }
}

type PrintContext = { logo: string | null; company: { name: string; phone: string | null }; emailSignedForm: boolean; instant: (d: Date) => string };
