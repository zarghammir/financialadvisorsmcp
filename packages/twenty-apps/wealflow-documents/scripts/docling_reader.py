import argparse
import hashlib
import hmac
import io
import json
import os
import queue
import re
import socketserver
import struct
import tempfile
import threading
from pathlib import Path

PROTOCOL=b'wealflow-docling-v1'
MAX_PAYLOAD=8*1024*1024
VERSION='docling-2.150.1-layout-v1'

class LayoutJobs:
 def __init__(self,folder,convert):
  self.folder=folder;folder.mkdir(parents=True,exist_ok=True,mode=0o700)
  self.convert=convert;self.pending=set();self.lock=threading.Lock();self.queue=queue.Queue()
  threading.Thread(target=self._work,daemon=True).start()
 def _name(self,key,suffix=''):
  if not re.fullmatch('[a-f0-9]{64}',key):raise ValueError('invalid cache key')
  return self.folder/(key+suffix+'.json')
 def _write(self,path,value):
  staged=path.with_suffix('.tmp');staged.write_text(json.dumps(value));staged.chmod(0o600);staged.replace(path)
 def layout(self,data):
  key=hashlib.sha256(VERSION.encode()+data).hexdigest();path=self._name(key)
  with self.lock:
   cached=json.loads(path.read_text()) if path.exists() else None
   upgrade=cached and cached.get('state')=='ready' and hasattr(self.convert,'enrich') and cached['layout'].get('cleanVersion')!=2
   if cached and not upgrade:return cached
   if key not in self.pending:self.pending.add(key);self.queue.put((key,data,cached['layout'] if upgrade else None))
  return {'state':'pending','key':key}
 def _work(self):
  while True:
   key,data,layout=self.queue.get()
   try:result={'state':'ready','key':key,'layout':self.convert.enrich(data,layout) if layout is not None else self.convert(data)}
   except Exception as error:result={'state':'failed','key':key,'errorClass':type(error).__name__}
   with self.lock:
    self._write(self._name(key),result);self.pending.discard(key)
   self.queue.task_done()
 def get_inventory(self,key,prompt):
  self._name(prompt)
  path=self._name(key,'-'+prompt)
  return json.loads(path.read_text()) if path.exists() else None
 def put_inventory(self,key,prompt,result):
  self._name(prompt)
  with self.lock:self._write(self._name(key,'-'+prompt),result)

class DoclingEngine:
 def __init__(self):self.converter=None;self.clean_ocr=None
 def enrich(self,data,layout):
  from PIL import Image
  from rapidocr import RapidOCR
  if self.clean_ocr is None:self.clean_ocr=RapidOCR()
  image=Image.open(io.BytesIO(data)).convert('L').point(lambda pixel:0 if pixel<105 else 255).convert('RGB')
  width,height=image.size;output=self.clean_ocr(image,return_word_box=True);items=[]
  for line_index,line in enumerate(output.word_results or []):
   for text,score,bounds in line:
    if not bounds or not text.strip():continue
    left=min(point[0] for point in bounds);right=max(point[0] for point in bounds)
    top=min(point[1] for point in bounds);bottom=max(point[1] for point in bounds)
    if right<=left or bottom<=top:continue
    items.append({'id':f'b{len(items)}','kind':'clean_word','row':line_index,'text':text,'box':{'boxX':max(0,left/width),'boxY':max(0,top/height),'boxWidth':min(width,right)/width-max(0,left/width),'boxHeight':min(height,bottom)/height-max(0,top/height)}})
  return {**layout,'cleanVersion':2,'cleanItems':items}
 def __call__(self,data):
  from docling.document_converter import DocumentConverter,ImageFormatOption
  from docling.datamodel.base_models import InputFormat
  from docling.datamodel.pipeline_options import PdfPipelineOptions,RapidOcrOptions
  if self.converter is None:
   options=PdfPipelineOptions(do_ocr=True,do_table_structure=True,ocr_options=RapidOcrOptions(backend='onnxruntime'),enable_remote_services=False)
   self.converter=DocumentConverter(format_options={InputFormat.IMAGE:ImageFormatOption(pipeline_options=options)})
  with tempfile.TemporaryDirectory(prefix='wealflow-docling-') as folder:
   source=Path(folder)/'page.png';source.write_bytes(data)
   result=self.converter.convert(source)
   document=result.document.export_to_dict()
  page=next(iter(document['pages'].values()));width=page['size']['width'];height=page['size']['height']
  def box(value):
   left,top,right,bottom=[value[k] for k in ['l','t','r','b']]
   if value.get('coord_origin')=='BOTTOMLEFT':top,bottom=height-top,height-bottom
   return {'boxX':left/width,'boxY':top/height,'boxWidth':(right-left)/width,'boxHeight':(bottom-top)/height}
  items=[]
  for item in document.get('texts',[]):
   if not item.get('prov') or not item.get('text','').strip():continue
   parent=item.get('parent',{}).get('$ref','')
   if parent.startswith('#/tables/'):continue
   items.append({'id':f'b{len(items)}','kind':item['label'],'text':item['text'],'box':box(item['prov'][0]['bbox'])})
  for table_index,table in enumerate(document.get('tables',[])):
   for cell in table.get('data',{}).get('table_cells',[]):
    bounds=cell.get('bbox')
    if not bounds:continue
    items.append({'id':f'b{len(items)}','kind':'table_cell','text':cell.get('text',''),'box':box(bounds),'table':table_index,'row':cell.get('start_row_offset_idx',0),'column':cell.get('start_col_offset_idx',0)})
  return self.enrich(data,{'version':VERSION,'width':width,'height':height,'items':items})

def exact(stream,length):
 data=bytearray()
 while len(data)<length:
  part=stream.read(length-len(data))
  if not part:raise EOFError()
  data.extend(part)
 return bytes(data)

def read_frame(stream,limit):
 length=struct.unpack('>I',exact(stream,4))[0]
 if length>limit:raise ValueError('frame too large')
 return exact(stream,length)

def send_frame(stream,value):
 data=json.dumps(value).encode()
 if len(data)>MAX_PAYLOAD:raise ValueError('answer too large')
 stream.write(struct.pack('>I',len(data))+data);stream.flush()

class Handler(socketserver.StreamRequestHandler):
 def handle(self):
  self.request.settimeout(10)
  try:
   nonce=exact(self.rfile,32)
   self.wfile.write(hmac.digest(self.server.secret,PROTOCOL+nonce,'sha256'));self.wfile.flush()
   proof=exact(self.rfile,32)
   if not hmac.compare_digest(proof,hmac.digest(self.server.secret,PROTOCOL+b'client'+nonce,'sha256')):return
   header=json.loads(read_frame(self.rfile,65536));payload=read_frame(self.rfile,MAX_PAYLOAD)
   if header['op']=='layout':
    if not payload.startswith(b'\x89PNG\r\n\x1a\n'):raise ValueError('expected PNG')
    result=self.server.jobs.layout(payload)
   elif header['op']=='get_inventory':
    cached=self.server.jobs.get_inventory(header['key'],header['prompt'])
    result={'state':'cache_hit','result':cached} if cached is not None else {'state':'cache_miss'}
   elif header['op']=='put_inventory':
    self.server.jobs.put_inventory(header['key'],header['prompt'],json.loads(payload));result={'state':'stored'}
   else:raise ValueError('unknown operation')
   send_frame(self.wfile,result)
  except (EOFError,ConnectionError,TimeoutError):pass
  except Exception as error:
   try:send_frame(self.wfile,{'state':'failed','errorClass':type(error).__name__})
   except Exception:pass

class Server(socketserver.ThreadingUnixStreamServer):
 daemon_threads=True

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--socket',required=True);parser.add_argument('--secret-file',required=True);parser.add_argument('--cache',required=True);args=parser.parse_args()
 secret=Path(args.secret_file).read_bytes().strip()
 if len(secret)<32:raise ValueError('secret too short')
 target=Path(args.socket)
 if target.parent.stat().st_mode&0o077:raise ValueError('socket directory must be private')
 with Server(str(target),Handler) as server:
  target.chmod(0o600);server.secret=secret;server.jobs=LayoutJobs(Path(args.cache),DoclingEngine())
  print(json.dumps({'event':'docling_reader_ready','version':VERSION}),flush=True)
  try:server.serve_forever()
  finally:target.unlink(missing_ok=True)

if __name__=='__main__':main()
