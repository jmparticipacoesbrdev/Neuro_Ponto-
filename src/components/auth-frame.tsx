import type { ReactNode } from 'react';
import { IconBrandBrain } from './icons';
import { Card, PageHeader } from './ui';

export function AuthFrame({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-8">
      <Card className="w-full max-w-md p-5 sm:p-8">
        <PageHeader icon={<IconBrandBrain size={28} />} title={title} subtitle={description} />
        <div className="mt-6">{children}</div>
      </Card>
    </main>
  );
}
