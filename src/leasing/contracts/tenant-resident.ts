/**
 * File: src/leasing/contracts/tenant-resident.ts
 * Purpose: The hand-off of a tenant lease to the core residents (Step 38), pure and unit-tested:
 *          tenantResidentDto() builds the body ResidentsService.create() takes for the Master Tenant —
 *          an INDIVIDUAL tenant = the person; a COMPANY tenant = its contact person (the contract keeps the company).
 *          The residents' own schema (Qatar rules, lease dates) is applied to it by the caller, so the rules stay ONE copy.
 */
import type { LeaseParty } from "../../generated/prisma/client.js";
import type { ResidentDto } from "../../residents/resident.schema.js";

type Party = Pick<LeaseParty, "type" | "name" | "phone" | "email" | "idType" | "idNumber" | "contactName" | "contactPhone" | "contactEmail" | "contactIdType" | "contactIdNumber">;

export function tenantResidentDto(party: Party, lease: { unitId: string; moveInDate: string; leaseStart: string; leaseEnd: string }): ResidentDto {
    const company = party.type === "COMPANY";
    return {
        unitId: lease.unitId,
        type: "master_tenant",
        name: company ? (party.contactName ?? "") : party.name,
        email: (company ? party.contactEmail : party.email) ?? null,
        phone: (company ? party.contactPhone : party.phone) ?? "",
        idType: ((company ? party.contactIdType : party.idType) ?? null) as ResidentDto["idType"],
        idNumber: (company ? party.contactIdNumber : party.idNumber) ?? null,
        // A company tenant: its name as a tag (tags are at most 30 characters)
        tags: company ? [party.name.slice(0, 30)] : [],
        appMember: false, // invited to the app later (PENDING → ACTIVE)
        moveInDate: lease.moveInDate,
        leaseStart: lease.leaseStart,
        leaseEnd: lease.leaseEnd,
    };
}
