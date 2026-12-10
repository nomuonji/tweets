import { getD1OperationalDrafts } from "@/lib/services/d1-operational-read";
import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase/admin";
import { fetchRecentPosts, fetchTopPosts } from "@/lib/services/firestore.server";

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const accountId = searchParams.get('accountId');

    if (!accountId) {
      return NextResponse.json(
        { ok: false, message: "Account ID is required." },
        { status: 400 },
      );
    }

    const [recentPosts, bestPostList, postCountSnap] = await Promise.all([
      fetchRecentPosts(accountId, 5).catch(()=>[]),
      fetchTopPosts(accountId, 1).catch(()=>[]),
      adminDb.collection("posts").where("account_id", "==", accountId).count().get().catch(()=>null),
    ]);

    const accountData = {
      stats: {
        postCount: postCountSnap?.data().count??null,
        bestPost: bestPostList[0] || null,
      },
      recentPosts,
    };

    // Also fetch drafts for the dashboard
    const drafts = (await getD1OperationalDrafts(accountId)).slice(0,20);

    return NextResponse.json({ ok: true, accountData, drafts, draftAuthority:"d1", analyticsAvailable:postCountSnap!==null });

  } catch (error) {
    console.error(`Failed to fetch dashboard data:`, error);
    return NextResponse.json(
      { ok: false, message: (error as Error).message },
      { status: 500 },
    );
  }
}
