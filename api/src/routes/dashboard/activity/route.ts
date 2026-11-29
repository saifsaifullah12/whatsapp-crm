import { NextRequest, NextResponse } from '@/lib/http';
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { loadActivity } from "@/lib/dashboard/queries";

export async function GET(request: NextRequest) {
  try {
    const { supabase } = await getCurrentAccount();
    const { searchParams } = new URL(request.url);
    const rawLimit = Number(searchParams.get("limit"));
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(Math.floor(rawLimit), 100)
        : 20;
    const items = await loadActivity(supabase, limit);
    return NextResponse.json(items);
  } catch (err) {
    return toErrorResponse(err);
  }
}
