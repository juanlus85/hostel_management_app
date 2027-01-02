import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RevenueRoomScopeSelect } from "../client/src/components/RevenueRoomScopeSelect";

const render = (excludeSharedRoom42: boolean) => renderToStaticMarkup(createElement(RevenueRoomScopeSelect, { excludeSharedRoom42, onChange: () => undefined }));

describe("Selector de la compartida 42 en Revenue", () => {
  it("incluye la compartida por defecto y permite excluirla con una etiqueta accesible", () => {
    const html = render(false);
    expect(html).toContain('aria-label="Incluir o excluir la habitación compartida 42"');
    expect(html).toContain('value="include" selected=""');
    expect(html).toContain("Con compartida · todas las habitaciones");
    expect(html).toContain("Sin compartida · excluir habitación 42");
    expect(html).toContain("min-w-0");
  });
  it("muestra el ámbito excluido sin ocultar la opción de volver al informe completo", () => {
    expect(render(true)).toContain('value="exclude" selected=""');
    expect(render(true)).toContain('value="include"');
  });
  it("transmite los dos cambios de selección como booleanos", () => {
    const onChange = vi.fn();
    const element = RevenueRoomScopeSelect({ excludeSharedRoom42: false, onChange });
    const select = element.props.children[1];
    select.props.onChange({ target: { value: "exclude" } });
    expect(onChange).toHaveBeenLastCalledWith(true);
    select.props.onChange({ target: { value: "include" } });
    expect(onChange).toHaveBeenLastCalledWith(false);
  });
});
