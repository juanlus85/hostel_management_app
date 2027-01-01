import { afterEach, describe, expect, it, vi } from "vitest";
import { messageFlowOrigin } from "./reservationMessageFlowRouter";

const request = (headers: Record<string, string>, protocol = "https") => ({
  header: (name: string) => headers[name],
  protocol,
});
afterEach(() => vi.unstubAllEnvs());
describe("Origen seguro de mensajes y pagos", () => {
  it("usa la URL explícita del VPS, no Origin ni un host manipulado", () => {
    vi.stubEnv("PUBLIC_APP_URL", "https://hostel.example.com/");
    expect(
      messageFlowOrigin(
        request({ origin: "https://evil.example", host: "evil.example" })
      )
    ).toBe("https://hostel.example.com");
  });
  it("ignora Origin y usa el host público del gateway", () => {
    vi.stubEnv("PUBLIC_APP_URL", "");
    expect(
      messageFlowOrigin(
        request({
          origin: "https://evil.example",
          "x-original-host": "hostelapp.manus.space",
          host: "internal",
        })
      )
    ).toBe("https://hostelapp.manus.space");
  });
  it("reconoce el host HTTPS de la vista previa", () => {
    vi.stubEnv("PUBLIC_APP_URL", "");
    expect(
      messageFlowOrigin(
        request(
          {
            "x-forwarded-host": "3000-example.us5.manus.computer",
            host: "localhost:3000",
          },
          "http"
        )
      )
    ).toBe("https://3000-example.us5.manus.computer");
  });
  it("permite localhost directo", () => {
    vi.stubEnv("PUBLIC_APP_URL", "");
    expect(messageFlowOrigin(request({ host: "localhost:3000" }, "http"))).toBe(
      "http://localhost:3000"
    );
  });
  it.each([
    "evil.example",
    "hostelapp.manus.space.evil.example",
    "a.manus.space,b.manus.space",
    "a.manus.space/path",
    "user@a.manus.space",
    "a.manus.space:1234",
  ])("rechaza host no fiable %s", host => {
    vi.stubEnv("PUBLIC_APP_URL", "");
    expect(() =>
      messageFlowOrigin(request({ "x-original-host": host }))
    ).toThrow();
  });
  it.each([
    "https://user:secret@hostel.example",
    "http://hostel.example",
    "javascript:alert(1)",
  ])("rechaza URL configurada insegura %s", url => {
    vi.stubEnv("PUBLIC_APP_URL", url);
    expect(() => messageFlowOrigin(request({}))).toThrow();
  });
  it("no usa un Origin sin host validado", () => {
    vi.stubEnv("PUBLIC_APP_URL", "");
    expect(() =>
      messageFlowOrigin(request({ origin: "https://hostel.example" }))
    ).toThrow();
  });
});
