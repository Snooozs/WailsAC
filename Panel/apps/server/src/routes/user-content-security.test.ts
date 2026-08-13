import { describe, expect, it } from "vitest";
import { chatMessageSchema } from "./chat.js";
import { createTicketSchema, ticketReplySchema } from "./tickets.js";

describe("user-authored plain-text boundaries", () => {
  it.each([
    "<script>alert('chat')</script>",
    '<img src=x onerror="alert(1)">',
    "<svg/onload=alert(1)>",
  ])("rejects HTML markup in chat messages", (content) => {
    expect(chatMessageSchema.safeParse({ content }).success).toBe(false);
  });

  it("rejects HTML markup in ticket titles and initial messages", () => {
    expect(createTicketSchema.safeParse({
      title: "<script>staff target</script>",
      content: "normal message",
    }).success).toBe(false);
    expect(createTicketSchema.safeParse({
      title: "Normal title",
      content: '<img src=x onerror="alert(1)">',
    }).success).toBe(false);
  });

  it("rejects HTML markup in ticket replies and unknown privilege fields", () => {
    expect(ticketReplySchema.safeParse({ content: "<b>unsafe</b>" }).success).toBe(false);
    expect(ticketReplySchema.safeParse({ content: "safe", isStaff: true }).success).toBe(false);
  });

  it("still accepts ordinary multiline text", () => {
    expect(chatMessageSchema.safeParse({ content: "Hello community" }).success).toBe(true);
    expect(createTicketSchema.safeParse({
      title: "Connection problem",
      content: "The server disconnected.\nPlease help.",
    }).success).toBe(true);
  });
});
