import { NextRequest, NextResponse } from '@/lib/http';
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import {
  browserTimeZone,
  loadOverview,
  parseOverviewRange,
} from "@/lib/dashboard/overview";

export async function GET(request: NextRequest) {
  try {
    const { supabase } = await getCurrentAccount();
    const { searchParams } = new URL(request.url);
    const days = parseOverviewRange(searchParams.get("days"));
    const tz = searchParams.get("tz")?.trim() || browserTimeZone();
    const overview = await loadOverview(supabase, days, tz);
    return NextResponse.json(overview);
  } catch (err) {
    return toErrorResponse(err);
  }
}
