// Who is signed in, for the account panel: a name, an email, a picture and an opaque key.
// Never a token and never the provider's identifiers.

import { NextResponse, type NextRequest } from "next/server";
import { personKey, serverAuth } from "@/lib/auth/server.ts";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = serverAuth();
  if (!auth) return new NextResponse(null, { status: 404 });
  const session = await auth.client.getSession(request);
  const headers = { "Cache-Control": "no-store" };
  if (!session) return NextResponse.json({ signedIn: false }, { headers });
  const { sub, name, email, picture } = session.user;
  return NextResponse.json({ signedIn: true, person: personKey(sub), name: name ?? null, email: email ?? null, picture: picture ?? null }, { headers });
}
