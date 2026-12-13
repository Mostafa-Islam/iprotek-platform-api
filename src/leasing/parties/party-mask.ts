/**
 * File: src/leasing/parties/party-mask.ts
 * Purpose: ID numbers of contract parties in lists: only the last 4 digits ("•••1234"). The full number is sent only on
 *          the party page to users with leasing.edit (pure, tested in party-mask.spec.ts).
 */

export const maskIdNumber = (value: string | null | undefined): string | null => {
    if (!value) return null;
    return value.length <= 4 ? "•••" : `•••${value.slice(-4)}`;
};
