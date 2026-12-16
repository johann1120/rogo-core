'use client';
import { useRouter } from 'next/navigation';
import { useRef } from 'react';
import { ProductWorkPane, type ProductWorkPaneProps } from './ProductWorkPane';

export function CreateWork(props: Pick<ProductWorkPaneProps, 'tree' | 'tenant' | 'me'>) {
  const router = useRouter();
  const leaving = useRef(false);
  const { id: productId, name } = props.tree.product;
  function exit(path: string) {
    if (leaving.current) return;
    leaving.current = true;
    router.replace(path);
  }
  return (
    <ProductWorkPane
      {...props}
      page={{ subject: { productId, name } }}
      onClose={() => {
        exit('/delivery');
      }}
      onCreated={(item) => {
        exit(`/work-items?item=${encodeURIComponent(item.displayNumber)}`);
      }}
    />
  );
}
