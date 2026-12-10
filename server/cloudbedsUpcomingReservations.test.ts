import { describe, expect, it, vi } from "vitest";
import {
  fetchCloudbedsUpcomingReservations,
  getMadridCalendarDatesFrom,
  getNextMadridCalendarDates,
  normalizeUpcomingReservation,
} from "./cloudbedsUpcomingReservations";

describe("normalizeUpcomingReservation", () => {
  it("extrae solo los datos operativos necesarios de una reserva futura", () => {
    const result = normalizeUpcomingReservation(
      { reservationID: "R-71", date: "2026-08-28", roomName: "15" },
      {
        reservationID: "R-71",
        status: "confirmed",
        checkInDate: "2026-08-28",
        checkOutDate: "2026-08-30",
        sourceName: "Booking.com",
        balance: "125.4",
        notes: "Llegada tardía",
        guests: [
          {
            firstName: "Ana",
            lastName: "García",
            email: "ana@example.com",
            phone: "+34955000000",
          },
        ],
        rooms: [{ roomTypeName: "Twin", roomName: "15" }],
      },
      "2026-08-28"
    );
    expect(result).toMatchObject({
      sourceReservationId: "R-71",
      guestName: "Ana García",
      checkInDate: "2026-08-28",
      checkOutDate: "2026-08-30",
      roomType: "Twin",
      roomNumber: "15",
      reservationStatus: "confirmed",
      guestCount: 1,
      reservationNotes: "Llegada tardía",
      amountPending: "125.40",
    });
    expect(result?.rawData).not.toContain("undefined");
  });

  it("calcula tres fechas de llegada de Madrid sin depender del formato regional", () => {
    expect(
      getNextMadridCalendarDates(new Date("2026-08-27T12:00:00.000Z"))
    ).toEqual(["2026-08-27", "2026-08-28", "2026-08-29"]);
  });

  it("incluye ayer, hoy y los trece días siguientes para la agenda operativa", () => {
    const dates = getNextMadridCalendarDates(new Date("2026-08-27T12:00:00.000Z"), 15, -1);
    expect(dates).toHaveLength(15);
    expect(dates[0]).toBe("2026-08-26");
    expect(dates[1]).toBe("2026-08-27");
    expect(dates.at(-1)).toBe("2026-09-09");
  });

  it("construye la ventana desde una fecha futura seleccionada", () => {
    expect(getMadridCalendarDatesFrom("2026-12-28", 5)).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
    ]);
    expect(() => getMadridCalendarDatesFrom("2026-02-30", 1)).toThrow(
      "La fecha de inicio no es válida"
    );
  });

  it("desanida el detalle real de una reserva antes de extraer huésped y habitación", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ reservationID: "R-72", date: "2026-08-28" }]),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            reservation: {
              reservationID: "R-72",
              confirmationNumber: "CB-772",
              check_in: "2026-08-28",
              check_out: "2026-08-30",
              guestList: [
                {
                  first_name: "Lucía",
                  last_name: "Martín",
                  email_address: "lucia@example.com",
                  mobile: "+34955000111",
                },
              ],
              reservationRooms: [{ room_type: "Twin", room_number: "15" }],
            },
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchCloudbedsUpcomingReservations(
      "cbat_test",
      "204754",
      ["2026-08-28"]
    );
    expect(result[0]).toMatchObject({
      guestName: "Lucía Martín",
      guestEmail: "lucia@example.com",
      guestPhone: "+34955000111",
      checkOutDate: "2026-08-30",
      roomType: "Twin",
      roomNumber: "15",
    });
    vi.unstubAllGlobals();
  });

  it("conserva una asignación por habitación cuando una reserva ocupa varias", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        return new Response(JSON.stringify([
          { reservationID: "R-77", date: "2026-08-28", roomID: "room-7", roomName: "7", roomTypeName: "Doble" },
          { reservationID: "R-77", date: "2026-08-28", roomID: "room-8", roomName: "8", roomTypeName: "Doble" },
          { reservationID: "R-77", date: "2026-08-28", roomID: "room-23", roomName: "23", roomTypeName: "Doble" },
        ]), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-77", checkInDate: "2026-08-28", checkOutDate: "2026-08-30",
          guestList: [{ guestName: "Familia Prueba" }],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations("cbat_test", "204754", ["2026-08-28"]);

    expect(result).toHaveLength(3);
    expect(result.map(reservation => reservation.roomNumber).sort()).toEqual(["23", "7", "8"]);
    expect(result.every(reservation => reservation.roomType === "Doble")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("no expande el grupo completo dentro de cada asignación física", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        return new Response(JSON.stringify([
          { reservationID: "R-77B", date: "2026-08-28", roomID: "room-7", roomName: "7", roomTypeName: "Doble" },
          { reservationID: "R-77B", date: "2026-08-28", roomID: "room-8", roomName: "8", roomTypeName: "Doble" },
        ]), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-77B", checkInDate: "2026-08-28", checkOutDate: "2026-08-30",
          guestList: [{ guestName: "Grupo Prueba" }],
          reservationRooms: [
            { roomID: "room-7", roomName: "7", roomTypeName: "Doble" },
            { roomID: "room-8", roomName: "8", roomTypeName: "Doble" },
            { roomID: "room-23", roomName: "23", roomTypeName: "Doble" },
          ],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations("cbat_test", "204754", ["2026-08-28"]);

    expect(result.map(reservation => reservation.roomNumber).sort()).toEqual(["7", "8"]);
    vi.unstubAllGlobals();
  });

  it("expande las habitaciones cuando Cloudbeds las incluye dentro del detalle", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        return new Response(JSON.stringify([
          { reservationID: "R-78", date: "2026-08-28" },
        ]), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-78", checkInDate: "2026-08-28", checkOutDate: "2026-08-30",
          guestList: [{ guestName: "Francisco Prueba" }],
          reservationRooms: [
            { roomID: "room-7", roomName: "7", roomTypeName: "Doble" },
            { roomID: "room-8", roomName: "8", roomTypeName: "Doble" },
            { roomID: "room-23", roomName: "23", roomTypeName: "Doble" },
          ],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations("cbat_test", "204754", ["2026-08-28"]);

    expect(result.map(reservation => reservation.roomNumber).sort()).toEqual(["23", "7", "8"]);
    expect(result.every(reservation => reservation.checkInDate === "2026-08-28" && reservation.checkOutDate === "2026-08-30")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("recorre estructuras anidadas de asignaciones sin depender de su nombre", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        return new Response(JSON.stringify([
          {
            reservationID: "R-79",
            allocation: {
              physicalUnits: [
                { room_id: "room-4", room_number: "4", room_type_name: "Twin" },
                { room_id: "room-7", room_number: "7", room_type_name: "Twin" },
                { room_id: "room-8", room_number: "8", room_type_name: "Twin" },
              ],
            },
          },
        ]), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-79", checkInDate: "2026-08-28", checkOutDate: "2026-08-30",
          guestList: [{ guestName: "Francisco Prueba" }],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations("cbat_test", "204754", ["2026-08-28"]);

    expect(result.map(reservation => reservation.roomNumber).sort()).toEqual(["4", "7", "8"]);
    expect(result.every(reservation => reservation.roomType === "Twin")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("consulta cada subreserva para recuperar todas las habitaciones de una reserva múltiple", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        return new Response(JSON.stringify([
          { reservationID: "R-80", subReservationID: "R-80" },
          { reservationID: "R-80", subReservationID: "R-80-1" },
          { reservationID: "R-80", subReservationID: "R-80-2" },
        ]), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-80", checkInDate: "2026-08-28", checkOutDate: "2026-08-30",
          guestList: [{ guestName: "Francisco Prueba" }],
          reservationRooms: [
            { subReservationID: "R-80" },
            { subReservationID: "R-80-1" },
            { subReservationID: "R-80-2" },
          ],
        } }), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservationRoomDetails")) {
        const subReservationID = url.searchParams.get("subReservationID");
        const rooms: Record<string, Record<string, string>> = {
          "R-80": { roomID: "room-35", roomNumber: "35", roomTypeName: "Twin" },
          "R-80-1": { roomID: "room-18", roomNumber: "18", roomTypeName: "Double" },
          "R-80-2": { roomID: "room-51", roomNumber: "51", roomTypeName: "Double" },
        };
        return new Response(JSON.stringify({ room: rooms[subReservationID || ""] }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations("cbat_test", "204754", ["2026-08-28"]);

    expect(result.map(reservation => reservation.roomNumber).sort()).toEqual(["18", "35", "51"]);
    expect(fetchMock.mock.calls.filter(([url]) => url.pathname.endsWith("/getReservationRoomDetails"))).toHaveLength(3);
    vi.unstubAllGlobals();
  });

  it("corta el tramo cuando una misma reserva cambia de habitación entre noches", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        const date = url.searchParams.get("date");
        const room = date === "2026-12-11" ? "51" : date === "2026-12-12" ? "35" : null;
        return new Response(JSON.stringify(room ? [{ reservationID: "R-POLESINANTI", date, roomName: room }] : []), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-POLESINANTI", checkInDate: "2026-12-09", checkOutDate: "2026-12-13",
          guestList: [{ guestName: "Giulia Polesinanti" }],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations(
      "cbat_test",
      "204754",
      ["2026-12-11", "2026-12-12"]
    );

    expect(result).toHaveLength(2);
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceReservationId: "R-POLESINANTI", roomNumber: "51", checkInDate: "2026-12-09", checkOutDate: "2026-12-12" }),
      expect.objectContaining({ sourceReservationId: "R-POLESINANTI", roomNumber: "35", checkInDate: "2026-12-12", checkOutDate: "2026-12-13" }),
    ]));
    vi.unstubAllGlobals();
  });

  it("no duplica una habitación si Cloudbeds omite una asignación diaria intermedia", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        const date = url.searchParams.get("date");
        return new Response(JSON.stringify(
          date === "2026-12-11" || date === "2026-12-13"
            ? [{ reservationID: "R-GAP", date, roomName: "51" }]
            : []
        ), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-GAP", checkInDate: "2026-12-11", checkOutDate: "2026-12-14",
          guestList: [{ guestName: "Reserva con hueco" }],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations(
      "cbat_test",
      "204754",
      ["2026-12-11", "2026-12-12", "2026-12-13"]
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ roomNumber: "51", checkInDate: "2026-12-11", checkOutDate: "2026-12-14" });
    vi.unstubAllGlobals();
  });

  it("no crea una estancia para la asignación del día de salida", async () => {
    const fetchMock = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/getReservationAssignments")) {
        return new Response(JSON.stringify([{ reservationID: "R-OUT", date: "2026-12-12", roomName: "51" }]), { status: 200 });
      }
      if (url.pathname.endsWith("/getReservation")) {
        return new Response(JSON.stringify({ reservation: {
          reservationID: "R-OUT", checkInDate: "2026-12-09", checkOutDate: "2026-12-12",
          guestList: [{ guestName: "Reserva salida" }],
        } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCloudbedsUpcomingReservations("cbat_test", "204754", ["2026-12-12"]);

    expect(result).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("extrae el detalle cuando Cloudbeds lo devuelve dentro de data", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ reservationID: "R-74", date: "2026-08-28" }]),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                reservationID: "R-74",
                check_in_date: "2026-08-28",
                date_departure: "2026-08-31",
                guestList: [
                  {
                    first_name: "Carlos",
                    last_name: "Ruiz",
                    mobile_phone_number: "+34600000456",
                  },
                ],
                roomAssignments: [
                  { room_number: "18", room_type_name: "Habitación privada" },
                ],
              },
            ],
          }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);
    let diagnostics:
      | { detailKeys: string[]; guestKeys: string[]; roomKeys: string[] }
      | undefined;
    const result = await fetchCloudbedsUpcomingReservations(
      "cbat_test",
      "204754",
      ["2026-08-28"],
      value => {
        diagnostics = value;
      }
    );
    expect(result[0]).toMatchObject({
      guestName: "Carlos Ruiz",
      guestPhone: "+34600000456",
      checkOutDate: "2026-08-31",
      roomType: "Habitación privada",
      roomNumber: "18",
    });
    expect(diagnostics).toMatchObject({
      detailKeys: expect.arrayContaining([
        "date_departure",
        "guestList",
        "roomAssignments",
      ]),
      guestKeys: expect.arrayContaining(["mobile_phone_number"]),
      roomKeys: expect.arrayContaining(["room_type_name"]),
      fieldShapes: { guestList: expect.stringContaining("lista con objeto") },
    });
    vi.unstubAllGlobals();
  });

  it("reconoce las variantes de salida, habitación y teléfono del detalle de Cloudbeds", () => {
    const result = normalizeUpcomingReservation(
      { reservationID: "R-73", date: "2026-08-28", room_type: "Dormitorio" },
      {
        reservationID: "R-73",
        startDate: "2026-08-28",
        endDate: "2026-08-31",
        primary_guest: {
          first_name: "Marta",
          last_name: "López",
          mobile_phone_number: "+34600000123",
        },
        assigned: { name: "12", room_type: { name: "Cama en dormitorio" } },
      },
      "2026-08-28"
    );
    expect(result).toMatchObject({
      guestPhone: "+34600000123",
      checkOutDate: "2026-08-31",
      roomType: "Cama en dormitorio",
      roomNumber: "12",
    });
  });

  it("extrae teléfono cuando guestList está indexado por identificador", () => {
    const result = normalizeUpcomingReservation(
      { reservationID: "R-75", date: "2026-08-28" },
      {
        reservationID: "R-75",
        startDate: "2026-08-28",
        endDate: "2026-08-29",
        guestList: {
          "185676926": {
            guestName: "Elena Soto",
            guestCellPhone: "+34600000789",
          },
        },
      },
      "2026-08-28"
    );
    expect(result).toMatchObject({
      guestName: "Elena Soto",
      guestPhone: "+34600000789",
      checkOutDate: "2026-08-29",
    });
  });

  it("recupera notas mediante el endpoint de Cloudbeds sin bloquear la importación", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ reservationID: "R-76", date: "2026-08-28" }]),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            reservation: {
              reservationID: "R-76",
              startDate: "2026-08-28",
              guestList: [{ guestName: "María Gil" }],
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ reservationNote: "Cuna solicitada" }] }),
          { status: 200 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchCloudbedsUpcomingReservations(
      "cbat_test",
      "204754",
      ["2026-08-28"]
    );
    expect(result[0]).toMatchObject({
      guestCount: 1,
      reservationNotes: "Cuna solicitada",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });
});
