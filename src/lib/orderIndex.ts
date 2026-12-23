import {useState,useEffect} from 'react';
import {inventoryRequest} from './inventoryApi';
import {useWorkspace} from './workspace';

export type IndexOrder={
  id:string; doNo:string; originalDo?:string|null; quantity:number; shipToParty:string; soldToParty:string; deliveryDate:string;
  itemId:string; unit:'Bags'|'MT'; medication:string; fmrOmed:string; reserved:number;
};
type Snapshot={revision:number;orders:IndexOrder[]};
export function useOrderIndex(enabled:boolean) {
  const {storageMode,revision,refresh}=useWorkspace();
  const [data,setData]=useState<Snapshot>();
  const [error,setError]=useState('');
  const [version,setVersion]=useState(0);
  const active=enabled&&storageMode==='database';
  useEffect(()=>{
    if(!active)return;
    let live=true;
    setError('');
    inventoryRequest<Snapshot>('/api/inventory/order-index').then(result=>{
      if(!live)return;
      if(result.revision!==revision) {setError('Workspace changed. Refresh to check the latest orders.');return;}
      setData(result);
    }).catch(()=>{if(live)setError('Order details unavailable.');});
    return ()=>{live=false;};
  },[active,revision,version]);
  return {orders:active&&data?.revision===revision?data?.orders:undefined,error:active?error:'',
    retry:()=>void refresh().then(()=>setVersion(v=>v+1))};
}
