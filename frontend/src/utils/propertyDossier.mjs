import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { ha } from "./propertyExposure.mjs";

export async function makeDossier({event, row, observation, address, fontBytes, demo = false}) {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    const font = await pdf.embedFont(fontBytes);
    pdf.setTitle("FloodLens · Fișă de expunere");
    let page, y;
    const ink = rgb(.08,.18,.2), teal = rgb(.03,.38,.38);
    function newPage() {
        page = pdf.addPage([595,842]);
        page.drawRectangle({x:0,y:786,width:595,height:56,color:teal});
        page.drawText("FloodLens   /   Fișă de expunere", {x:38,y:806,size:17,font,color:rgb(1,1,1)});
        y = 758;
    }
    function line(text, size=11, color=ink) {
        let buffer = "";
        const flush = () => {
            if (y < 42) newPage();
            page.drawText(buffer, {x:38,y,size,font,color}); y -= size + 6; buffer = "";
        };
        for (const word of String(text).replace(/\s+/g," ").split(" ")) {
            if (buffer && font.widthOfTextAtSize(buffer+" "+word,size)>516) flush();
            for (const ch of (buffer ? " " : "")+word) {
                if (font.widthOfTextAtSize(buffer+ch,size)>516) flush();
                buffer += ch;
            }
        }
        flush();
    }
    newPage();
    if (demo) line("EXEMPLU · Client și proprietate fictive",11,teal);
    line(event.title,18);
    line([row.company_clients?.name,row.name].filter(Boolean).join(" · "),14);
    line(address || "Adresă nespecificată");
    line([row.company_clients?.email,row.company_clients?.phone].filter(Boolean).join(" · ") || "Contact neînregistrat");
    y -= 10;
    line(row.status,16,teal);
    line(row.reason);
    if (row.boundary_geojson && row.valid) {
        if (y < 270) newPage();
        const parcel = row.boundary_geojson.type === "MultiPolygon" ? row.boundary_geojson.coordinates : [row.boundary_geojson.coordinates];
        const bounds = parcel.flatMap(p=>p[0]).reduce(([w,s,e,n],[x,y])=>[Math.min(w,x),Math.min(s,y),Math.max(e,x),Math.max(n,y)],[180,90,-180,-90]);
        const [w,s,e,n] = bounds;
        const k = Math.cos((s+n)*Math.PI/360);
        const scale = Math.min(484/((e-w)*k),135/(n-s));
        const shape = ring => ring.map(([x,lat],i)=> (i?"L":"M")+((x-w)*k*scale).toFixed(3)+" "+((n-lat)*scale).toFixed(3)).join(" ")+" Z";
        const colours = [rgb(.89,.89,.89),rgb(.68,.87,.79),rgb(.18,.46,.77)];
        const layers = [parcel,row.valid,row.wet];
        layers.forEach((polygons,i)=>polygons.forEach(rings=>{
            // Opposite winding for holes, including rings supplied by the editor.
            const paths = rings.map((ring,j)=>{
                const signed = ring.slice(1).reduce((a,p,i)=>a+ring[i][0]*p[1]-p[0]*ring[i][1],0);
                return shape((signed>0)===(j===0) ? ring : [...ring].reverse());
            });
            page.drawSvgPath(paths.join(" "),{x:48,y:y-8,color:colours[i],borderColor:ink,borderWidth:i?0:.8});
        }));
        y -= 162;
        line("Contur declarat · verde = analizat · albastru = apă detectată · gri = necunoscut",9);
        line("Suprafață cu apă detectată în parcelă: "+ha(row.wetHa));
    } else if (row.latitude != null) {
        line("Coordonate de referință: "+row.latitude+", "+row.longitude);
    }
    y -= 8;
    if (observation.observations) {
        line("Detecții din "+observation.day+" UTC",13,teal);
        line("Suprafața include apa detectată cel puțin o dată. Zonele suprapuse se numără o singură dată.");
        for (const o of observation.observations) {
            line(o.source+" · "+new Date(o.acquired_at).toISOString().slice(11,19)+" UTC · "+o.result);
            line(o.observation_id,9);
        }
        for (const o of observation.skipped ?? []) line("Observație indisponibilă: "+o.observation_id,9);
    } else {
    line("Observația folosită",13,teal);
    line(observation.source+" · "+new Date(observation.acquired_at).toISOString().replace("T"," ").replace(/\.\d+Z$/," UTC"));
    line("ID observație: "+observation.observation_id,9);
    }
    if (observation.run_id) line("ID rulare: "+observation.run_id,9);
    line("Generat la "+new Date().toISOString().slice(0,16).replace("T"," ")+" UTC",9);
    y -= 8;
    line("Interpretare",13,teal);
    line("Detecția indică expunere potențială la momentul achiziției. Verificarea pe teren și documentele dosarului sunt necesare pentru stabilirea cauzei și a pagubei. Zonele fără acoperire rămân necunoscute.");
    return pdf.save();
}
