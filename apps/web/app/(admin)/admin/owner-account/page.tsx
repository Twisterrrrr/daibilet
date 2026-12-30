import { redirect } from 'next/navigation';
import { getStaffWebIdentity } from '@/server/staff-editorial-api';

export default async function OwnerAccountPage() {
  const staff = await getStaffWebIdentity();
  if (staff?.kind !== 'ready' || !staff.owner) redirect('/admin/rewrite-queue');
  return <h1 className="text-xl font-semibold">Вход владельца подтверждён</h1>;
}
