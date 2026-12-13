import { audiencePrompt } from "@/lib/audience-context";
import { NextResponse } from "next/server";
import { buildPrompt } from "@/lib/gemini/prompt";
import type { SimulateRequestBody } from "@/app/api/gemini/simulate/route";
import type { ProductDoc } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SimulateRequestBody & {
      accountId?: string;
      characterVersion?: number;
      promoProduct?: ProductDoc | null;
    };

    const prompt = buildPrompt(
      body.topPosts ?? [],
      body.referencePosts ?? [],
      body.recentPosts ?? [],
      body.drafts ?? [],
      [], // extraAvoid is not needed for preview
      body.tips ?? [],
      body.exemplaryPosts ?? [],
      body.concept,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      body.promoProduct ?? null,
      body.platform ?? "x",
    ) + audiencePrompt(body.accountId ?? "", body.characterVersion ?? 0);

    return NextResponse.json({ ok: true, prompt });
  } catch (error) {
    return NextResponse.json(
      { ok: false, message: (error as Error).message },
      { status: 500 }
    );
  }
}
