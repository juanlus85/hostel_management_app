import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

// Ejecuta los helpers reales del componente, sin montar la app ni llamar servicios.
function exportedHelper(path: string, name: string) {
  const source = readFileSync(path, "utf8");
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const helper = file.statements.find(
    node => ts.isFunctionDeclaration(node) && node.name?.text === name
  );
  if (!helper) throw new Error(`Helper no encontrado: ${name}`);
  const js = ts.transpileModule(helper.getText(file), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  const sandbox: Record<string, any> = { exports: {} };
  vm.runInNewContext(js, sandbox);
  return { run: sandbox.exports[name], sandbox };
}
const policy = exportedHelper(
  "client/src/pages/CheckinOnlinePublico.tsx",
  "resolveOnlineCheckinPolicy"
).run;
const result = (
  isEarly: boolean,
  isManual: boolean,
  paymentLocked: boolean,
  canShowCodes: boolean
) => ({ isEarly, isManual, paymentLocked, canShowCodes });
afterEach(() => vi.restoreAllMocks());
describe("Política pública del componente", () => {
  it.each([
    [
      {
        purpose: "manual",
        checkinMode: "early",
        sendCodes: false,
        completed: true,
      },
      result(false, true, false, false),
    ],
    [
      { checkinMode: "access", sendCodes: false, completed: true },
      result(false, true, false, false),
    ],
    [
      { checkinMode: "early", sendCodes: false, completed: true },
      result(true, false, false, false),
    ],
    [
      { purpose: "early", sendCodes: true, completed: true },
      result(true, false, false, false),
    ],
    [
      {
        purpose: "manual",
        paymentRequired: true,
        paymentStatus: "paid",
        formUnlocked: true,
        sendCodes: true,
        completed: true,
      },
      result(false, true, false, false),
    ],
    [
      {
        purpose: "access",
        paymentRequired: true,
        paymentStatus: "pending",
        formUnlocked: true,
        completed: true,
      },
      result(false, false, true, false),
    ],
    [
      {
        purpose: "access",
        paymentRequired: true,
        paymentStatus: "paid",
        formUnlocked: false,
        completed: true,
      },
      result(false, false, true, false),
    ],
    [
      {
        purpose: "access",
        paymentRequired: true,
        paymentStatus: "paid",
        formUnlocked: true,
        completed: false,
      },
      result(false, false, false, false),
    ],
    [
      {
        purpose: "access",
        paymentRequired: true,
        paymentStatus: "paid",
        formUnlocked: true,
        completed: true,
      },
      result(false, false, false, true),
    ],
    [
      { checkinMode: "access", completed: true },
      result(false, false, false, true),
    ],
    [
      { purpose: "access", paymentRequired: true, completed: true },
      result(false, false, true, false),
    ],
    [
      {
        purpose: "access",
        checkinMode: "early",
        sendCodes: true,
        completed: true,
      },
      result(false, false, false, true),
    ],
  ])("respeta modalidad, pago y finalización %#", (input, expected) =>
    expect(policy(input)).toEqual(expected)
  );
});
describe("Copiar el borrador editado", () => {
  it.each(["native", "denied", "fallback", "failure"])(
    "gestiona %s sin fingir éxito",
    async mode => {
      const { run, sandbox } = exportedHelper(
        "client/src/components/ReservationMessageComposer.tsx",
        "copyReservationMessage"
      );
      const focus = vi.fn();
      class Element {
        focus = focus;
      }
      const writeText = vi.fn(async () => {
        if (mode === "denied" || mode === "failure") throw new Error("denied");
      });
      const textarea = {
        style: {},
        value: "",
        setAttribute: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
        remove: vi.fn(),
      };
      const appendChild = vi.fn();
      sandbox.HTMLElement = Element;
      sandbox.navigator =
        mode === "fallback" ? {} : { clipboard: { writeText } };
      sandbox.document = {
        activeElement: new Element(),
        getSelection: () => null,
        createElement: () => textarea,
        body: { appendChild },
        execCommand: () => mode !== "failure",
      };
      if (mode === "failure")
        await expect(run("Texto editado del huésped")).rejects.toThrow(
          "No se pudo copiar"
        );
      else await run("Texto editado del huésped");
      if (mode === "native") {
        expect(writeText).toHaveBeenCalledWith("Texto editado del huésped");
        expect(appendChild).not.toHaveBeenCalled();
      } else {
        expect(textarea.value).toBe("Texto editado del huésped");
        expect(textarea.select).toHaveBeenCalled();
        expect(textarea.remove).toHaveBeenCalled();
        expect(focus).toHaveBeenCalled();
      }
    }
  );
});
