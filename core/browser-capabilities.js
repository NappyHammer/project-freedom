import { CapabilityRegistry } from "./capability-registry.js";
import { TaskOrchestrator } from "./task-orchestrator.js";

export function createBrowserCoreCapabilities({memoryStore,notesKey="notes",chatKey="chat",getHistory=()=>[],setHistory=()=>{},maxNotes=500,maxMessages=30}={}) {
  if(!memoryStore||!["get","set","delete"].every(name=>typeof memoryStore[name]==="function"))throw new TypeError("Browser core capabilities require a MemoryStore.");
  if(typeof getHistory!=="function"||typeof setHistory!=="function")throw new TypeError("Browser core capabilities require history accessors.");
  const registry=new CapabilityRegistry();
  registry.register({id:"memory.notes.read",version:"1.1.0",execution:"local",tasks:["memory.read"],permissions:[],checkAvailability:()=>true,
    async execute(input={}){const max=Number.isInteger(input.maxCharacters)?Math.max(0,Math.min(input.maxCharacters,4000)):1600;const notes=(await memoryStore.get(notesKey,[])).filter(n=>typeof n==="string");return {notes,noteContext:notes.map(n=>"- "+n).join("\n").slice(0,max)};},
    validateOutput:o=>!!o&&Array.isArray(o.notes)&&typeof o.noteContext==="string"});
  registry.register({id:"memory.notes.add",version:"1.0.0",execution:"local",tasks:["memory.add"],permissions:[],checkAvailability:()=>true,
    async execute(input={}){const note=typeof input.note==="string"?input.note.trim():"";if(!note||note.length>2000)throw new TypeError("A note must contain 1–2,000 characters.");const notes=(await memoryStore.get(notesKey,[])).filter(n=>typeof n==="string");notes.unshift(note);await memoryStore.set(notesKey,notes.slice(0,maxNotes));return {saved:true,count:Math.min(notes.length,maxNotes)};},
    validateOutput:o=>o?.saved===true&&Number.isInteger(o.count)});
  registry.register({id:"memory.notes.delete",version:"1.0.0",execution:"local",tasks:["memory.delete"],permissions:[],checkAvailability:()=>true,
    async execute(input={}){if(!Number.isInteger(input.index)||input.index<0)throw new TypeError("A valid note index is required.");const notes=(await memoryStore.get(notesKey,[])).filter(n=>typeof n==="string");if(input.index>=notes.length)throw new RangeError("That note no longer exists. Refresh the notes list.");notes.splice(input.index,1);await memoryStore.set(notesKey,notes);return {deleted:true,count:notes.length};},
    validateOutput:o=>o?.deleted===true&&Number.isInteger(o.count)});
  registry.register({id:"memory.notes.clear",version:"1.0.0",execution:"local",tasks:["memory.clear"],permissions:[],checkAvailability:()=>true,
    async execute(){await memoryStore.delete(notesKey);return {cleared:true};},validateOutput:o=>o?.cleared===true});
  registry.register({id:"conversation.history.read",version:"1.1.0",execution:"local",tasks:["conversation.read"],permissions:[],checkAvailability:()=>true,
    async execute(input={}){const limit=Number.isInteger(input.limit)?Math.max(0,Math.min(input.limit,maxMessages)):8;const maxChars=Number.isInteger(input.maxMessageCharacters)?Math.max(100,Math.min(input.maxMessageCharacters,12000)):1000;const saved=(await memoryStore.get(chatKey,[])).filter(m=>m&&["user","assistant"].includes(m.role)&&typeof m.content==="string");const messages=limit===0?[]:saved.slice(-limit).map(m=>({role:m.role,content:m.content.slice(0,maxChars)}));setHistory(saved.slice(-maxMessages));return {messages};},
    validateOutput:o=>!!o&&Array.isArray(o.messages)});
  registry.register({id:"conversation.history.save",version:"1.0.0",execution:"local",tasks:["conversation.save"],permissions:[],checkAvailability:()=>Array.isArray(getHistory()),
    async execute(input={}){const messages=Array.isArray(input.messages)?input.messages:getHistory();if(messages.length>maxMessages||messages.some(m=>!m||!["user","assistant"].includes(m.role)||typeof m.content!=="string"||m.content.length>12000))throw new TypeError("Conversation history contains an invalid or oversized message.");await memoryStore.set(chatKey,messages);return {saved:true,count:messages.length};},
    validateOutput:o=>o?.saved===true&&Number.isInteger(o.count)});
  registry.register({id:"conversation.history.clear",version:"1.0.0",execution:"local",tasks:["conversation.clear"],permissions:[],checkAvailability:()=>true,
    async execute(){await memoryStore.delete(chatKey);setHistory([]);return {cleared:true};},validateOutput:o=>o?.cleared===true});
  return {registry,orchestrator:new TaskOrchestrator({capabilities:registry,maxSteps:4,maxConcurrency:2})};
}
