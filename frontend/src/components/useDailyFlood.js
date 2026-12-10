import {useEffect,useMemo,useState} from "react";
import {supabase} from "../config/supabase";
import {observationsOnDay} from "../utils/dailyFlood.mjs";

const url = layer => supabase.storage.from("public-demo-layers").getPublicUrl(layer.storage_path).data.publicUrl;
export function useDailyFlood(event,runId,day,excluded) {
    const options = useMemo(()=>observationsOnDay(event.event_layers ?? [],day,runId),[event.event_layers,day,runId]);
    const selected = useMemo(()=>options.filter(row=>!excluded.includes(row.key)),[options,excluded]);
    const request = useMemo(()=> selected.map(row=>({
        run_id:row.run_id, source:row.source, acquired_at:row.acquired_at, observation_id:row.observation_id,
        coverageUrl:url(row.parts.valid_coverage[0]), floodUrl:url(row.parts.flood_extent[0])
    })),[selected]);
    const [loaded,setLoaded] = useState(null);
    const [retry,setRetry] = useState(0);
    useEffect(()=>{
        if (!request.length) return;
        const worker = new Worker(new URL("../utils/dailyFlood.worker.js",import.meta.url),{type:"module"});
        worker.onmessage = ({data}) => setLoaded({request,retry,data});
        worker.onerror = () => setLoaded({request,retry,data:{error:"Calculul straturilor a eșuat."}});
        worker.postMessage({inputs:request,aoi:event.aoi_geojson});
        return ()=>worker.terminate();
    },[request,retry,event.aoi_geojson]);
    return {options,selected,data:loaded?.request===request && loaded.retry===retry ? loaded.data : null,reload:()=>setRetry(n=>n+1)};
}
