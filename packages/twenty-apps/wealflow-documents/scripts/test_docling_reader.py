import importlib.util
import json
import tempfile
import time
import unittest
from pathlib import Path

spec=importlib.util.spec_from_file_location('docling_reader',Path(__file__).with_name('docling_reader.py'))
reader=importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)

class CacheTests(unittest.TestCase):
 def test_page_job_completes_once_and_reuses_its_cache(self):
  calls=[]
  with tempfile.TemporaryDirectory() as folder:
   jobs=reader.LayoutJobs(Path(folder),lambda data:(calls.append(data) or {'version':'synthetic','items':[]}))
   first=jobs.layout(b'png-test')
   for _ in range(100):
    result=jobs.layout(b'png-test')
    if result['state']=='ready':break
    time.sleep(.01)
   self.assertEqual(result['state'],'ready')
   self.assertEqual(len(calls),1)
   self.assertEqual(first['key'],result['key'])
 def test_enriches_old_layout_without_repeating_the_layout_parse(self):
  class Engine:
   def __call__(self,data):raise AssertionError('old layout must be reused')
   def enrich(self,data,layout):return {**layout,'cleanVersion':2,'cleanItems':[]}
  with tempfile.TemporaryDirectory() as folder:
   data=b'old-page';key=reader.hashlib.sha256(reader.VERSION.encode()+data).hexdigest()
   Path(folder,key+'.json').write_text(json.dumps({'state':'ready','key':key,'layout':{'items':[{'id':'b0','text':'same'}]}}))
   jobs=reader.LayoutJobs(Path(folder),Engine())
   for _ in range(100):
    result=jobs.layout(data)
    if result['state']=='ready':break
    time.sleep(.01)
   self.assertEqual(result['layout']['cleanVersion'],2)
   self.assertEqual(result['layout']['items'][0]['text'],'same')
 def test_completed_inventory_is_scoped_to_image_and_prompt_version(self):
  with tempfile.TemporaryDirectory() as folder:
   jobs=reader.LayoutJobs(Path(folder),lambda data:{'items':[]})
   key=jobs.layout(b'first')['key']
   jobs.queue.join()
   jobs.put_inventory(key,'a'*64,{'facts':[{'fieldLabel':'Synthetic'}]})
   self.assertIsNone(jobs.get_inventory(key,'b'*64))
   self.assertEqual(jobs.get_inventory(key,'a'*64)['facts'][0]['fieldLabel'],'Synthetic')
   with self.assertRaises(ValueError):jobs.get_inventory('../secret','a'*64)
 def test_failed_parse_exposes_a_class_without_document_contents(self):
  def fail(data):raise ValueError('PRIVATE DOCUMENT VALUE')
  with tempfile.TemporaryDirectory() as folder:
   jobs=reader.LayoutJobs(Path(folder),fail)
   for _ in range(100):
    result=jobs.layout(b'broken')
    if result['state']=='failed':break
    time.sleep(.01)
   self.assertEqual(result['errorClass'],'ValueError')
   self.assertNotIn('PRIVATE',json.dumps(result))

if __name__=='__main__':unittest.main()
