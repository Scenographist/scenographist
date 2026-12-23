import { expect, it } from "vitest";
import { uploadFailure } from "./upload-failure";

it("shows the server's explanation, and the status when there is none", async () => {
  const said = async (body: string, status = 415) => (await uploadFailure(new Response(body, { status }))).message;
  expect(await said('{"error":"The file\'s content does not match its type."}')).toBe("The file's content does not match its type.");
  for (const body of ["", "<html>", "null", '{"error":""}', '{"error":{"code":1}}', '"text"'])
    expect(await said(body, 502), body).toBe("Upload failed (502)");
});
