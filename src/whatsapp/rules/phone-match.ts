/**
 * File: src/whatsapp/rules/phone-match.ts
 * Purpose: One form for phone numbers (Step 44), pure and unit-tested: "+97455123456". WhatsApp sends "97455123456", our records have
 *          "+974 55123456", people type "5512 3456" or "00974…".
 */
// null = not a phone number. 8 digits alone = a Qatar number
export function normalPhone(text: string): string | null {
    const digits = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[\s()./-]/g, "");
    if (!/^\+?\d+$/.test(digits)) return null;
    let number = digits.replace(/^\+/, "");
    if (!digits.startsWith("+") && number.startsWith("00")) number = number.slice(2);
    if (/^[3-7]\d{7}$/.test(number) && !digits.startsWith("+")) number = `974${number}`;
    if (number.startsWith("974") && number.length !== 11) return null; // Qatar: exactly 8 digits after the code
    return number.length >= 9 && number.length <= 15 && !number.startsWith("0") ? `+${number}` : null;
}
