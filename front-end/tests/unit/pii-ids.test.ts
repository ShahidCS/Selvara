/* BP-020: the identity numbers added to the PII blocker (lib/idNumbers.ts) and one-word names (lib/pii.ts). The numbers are the published
   examples of each scheme or built for the test; none belongs to a person. */
import { describe, expect, it } from "vitest";
import { verhoeff } from "@/lib/idNumbers";
import { NamesMatcher, findPii, maskPii, nameFromAddress, oneWordNameOk } from "@/lib/pii";

const kinds = (text: string) => findPii([{ where: "x", text }]).map((f) => f.kind);
describe("national identity numbers with a check digit", () => {
  const VALID: [string, string][] = [
    ["Saudi national ID", "1000000008"], ["Iqama", "2000000006"], ["Iqama, named", "National ID: 1700000001"], ["Aadhaar", "2341 2341 2346"], ["Aadhaar, no spaces", "234123412346"], ["PAN", "ABCPE1234F"],
    ["Spanish DNI", "12345678Z"], ["Spanish NIE", "X1234567L"], ["French NIR", "2 55 08 14 168 025 38"], ["French NIR, no spaces", "255081416802538"], ["Italian codice fiscale", "RSSMRA85T10A562S"],
    ["German tax ID", "86 095 742 719"], ["German tax ID, no spaces", "47036892816"], ["Belgian national number", "85.07.30-033.28"], ["PESEL", "44051401359"], ["Swedish personnummer", "811228-9874"],
    ["Dutch BSN", "BSN 111222333"], ["Portuguese NIF", "NIF 123456789"],
  ];
  it.each(VALID)("finds and masks a %s", (_n, id) => {
    expect(kinds(`The form says ${id}, filed today.`)).toEqual(["national identity number"]);
    expect(maskPii(`The form says ${id}, filed today.`)).toBe("The form says [NATIONAL_ID], filed today.");
  });
  it.each(VALID.filter(([n]) => n !== "PAN"))("leaves a %s with a wrong check digit", (_n, id) => {
    const last = id.at(-1)!; const wrong = id.slice(0, -1) + (/\d/.test(last) ? String((Number(last) + 1) % 10) : last === "Q" ? "R" : "Q");
    expect(kinds(`The form says ${wrong}, filed today.`)).toEqual([]);
  });
  it("leaves ordinary numbers of the same length", () => {
    for (const text of [
      "At 1700000001 the job ran", // a time in seconds that passes the Saudi check
      "AWS account 234123412346", "account id: 234123412346", "arn:aws:iam:eu-west-1:234123412346:role/audit", // a cloud account that passes Aadhaar's
      "111222333 rows", "invoice 123456789", // nine digits are taken for an identity number only after their name
      "Build 12345678901", "EUR 1,000,000,008.00", "ticket 20261225-0001", "order 85073003399", "R-100, ISO 27001:2022, 2026-12-25 10:30:00", "hash 1000000008ab",
    ]) expect([text, kinds(text)]).toEqual([text, []]);
  });
  it("a payment card is still a payment card, whether or not twelve of its digits would pass", () => {
    expect(maskPii("Card 4111 1111 1111 1111 on file")).toBe("Card [CARD] on file"); expect(kinds("4111 1111 1111 1112")).toEqual([]);
  });
  it("Verhoeff's own example", () => { expect(verhoeff("2363")).toBe(true); for (const x of ["2364", "3263", "2633"]) expect(verhoeff(x)).toBe(false); });
});

describe("one-word names", () => {
  it("are looked for only when they cannot be mistaken for ordinary words", () => {
    expect(["Suharto", "O'Brien", "Zoëlle"].map(oneWordNameOk)).toEqual([true, true, true]);
    expect(["Mark", "Sam", "Grant", "Victoria", "Audit", "suharto", "Agent47", "Suharto Widodo"].map(oneWordNameOk)).toEqual([false, false, false, false, false, false, false, false]);
  });
  it("are found only written as the name is, beside full names", () => {
    const people = ["Suharto", "Grant", "Casey Lin"]; const m = new NamesMatcher(people, people);
    expect(maskPii("Suharto's access, for Casey Lin and Suharto-led work. suharto, Suhartono and the Grant stay.", m)).toBe("[PERSON]'s access, for [PERSON] and [PERSON]-led work. suharto, Suhartono and the Grant stay.");
    expect(new NamesMatcher(people).spans("Suharto")).toEqual([]); // only for a list given as one-word names
  });
  it("an address gives a name only when it spells one out", () => {
    expect(["lena.ortiz@vendor.example", "Lena_Marie-Ortiz+x@vendor.example"].map(nameFromAddress)).toEqual(["lena ortiz", "lena marie ortiz"]);
    expect(["security.team@v.example", "access.control@v.example", "risk.register@v.example", "lortiz@v.example", "l.ortiz@v.example", "lena.ortiz2@v.example"].map(nameFromAddress)).toEqual([null, null, null, null, null, null]);
  });
});
