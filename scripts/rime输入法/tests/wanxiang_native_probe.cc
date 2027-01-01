#include <rime_api.h>
#include <rime/schema.h>
#include <rime/gear/grammar.h>
#include <cmath>
#include <memory>
#include <chrono>
#include <cstring>
#include <ctime>
#include <iostream>
#include <string>
#include <dlfcn.h>
using namespace std;
using namespace chrono;
int main(int argc,char**argv){
  if(argc<4)return 2;
  auto plugin=getenv("RIME_LUA_PLUGIN");
  if(!plugin){cerr<<"RIME_LUA_PLUGIN missing"<<endl;return 1;}
  if(!dlopen(plugin,RTLD_NOW|RTLD_GLOBAL)){cerr<<dlerror()<<endl;return 1;}
  auto octagram=getenv("RIME_OCTAGRAM_PLUGIN");
  if(!octagram||!dlopen(octagram,RTLD_NOW|RTLD_GLOBAL)){cerr<<"Octagram plugin missing or failed to load: "<<(octagram?dlerror():"RIME_OCTAGRAM_PLUGIN")<<endl;return 1;}
  auto a=rime_get_api();RIME_STRUCT(RimeTraits,t);
  const char* mods[]={"default","deployer","lua","octagram",nullptr};
  t.shared_data_dir=argv[1];t.user_data_dir=argv[2];t.app_name="rime.isolated_probe";t.distribution_name="probe";t.distribution_code_name="probe";t.distribution_version="1";t.modules=mods;t.min_log_level=2;
  a->setup(&t);a->initialize(&t);
  if(string(argv[3])=="deploy"){if(a->start_maintenance(true))a->join_maintenance_thread();a->finalize();return 0;}
  RimeSessionId sid=a->create_session();if(!sid||!a->select_schema(sid,"wanxiang_lite")){cerr<<"schema not ready\n";return 2;}
  a->set_option(sid,"ascii_mode",False);
  // Fail closed in the developer fixture if a named model was present but
  // the Grammar component was not activated, or it only gives fixed scores.
  // This verifies actual word-context sensitivity before any benchmark.
  {
    rime::Schema schema("wanxiang_lite");
    auto component = rime::Grammar::Require("grammar");
    std::unique_ptr<rime::Grammar> grammar(component ? component->Create(schema.config()) : nullptr);
    if (!grammar) { cerr<<"GRAMMAR_COMPONENT_MISSING\n"; return 3; }
    double q1=grammar->Query("以后会有","机会",true);
    double q2=grammar->Query("以后会有","几乎",true);
    if (!std::isfinite(q1)||!std::isfinite(q2)||std::abs(q1-q2)<1e-6) {
      cerr<<"GRAMMAR_CONTEXT_SCORES_NOT_DISTINCT "<<q1<<" "<<q2<<"\n"; return 3;
    }
    cerr<<"GRAMMAR_CONTEXT_ACTIVE "<<q1<<" "<<q2<<"\n";
  }
  // Optional host initialization mirrors the 26-key frontend after selecting Lite.
  if (getenv("RIME_DEFAULT_LITE_PREDICTION") && !a->get_option(sid,"user_predict_off") &&
      !a->get_option(sid,"user_predict_reorder") && !a->get_option(sid,"user_predict_post"))
    a->set_option(sid,"user_predict_post",True);
  if (string(argv[3])=="interact") {
    string token;
    while (getline(cin,token)) {
      if (token=="@pick") a->select_candidate(sid,0);
      else if(token.size()==7 && token.compare(0,6,"@pick ")==0 && token[6]>='1' && token[6]<='9')
        a->select_candidate(sid,static_cast<size_t>(token[6]-'0'));
      else if (token=="@space") a->process_key(sid,32,0);
      else if (token=="@escape") a->process_key(sid,65307,0);
      else for (char k:token) a->process_key(sid,k,0);
      RIME_STRUCT(RimeCommit,k); string commit;
      if(a->get_commit(sid,&k)){commit=k.text;a->free_commit(&k);}
      RIME_STRUCT(RimeContext,c); a->get_context(sid,&c);
      cout<<token<<"\t"<<commit<<"\t"<<(c.composition.preedit?c.composition.preedit:"")<<"\t";
      for(int n=0;n<c.menu.num_candidates;n++){if(n) cout<<"|";cout<<c.menu.candidates[n].text;}
      cout<<"\n"; a->free_context(&c);
    }
    a->destroy_session(sid);a->finalize();return 0;
  }
  string line;
  while(getline(cin,line)){
    if(line.empty())continue;
    // Separate diagnostic pass: raw<TAB>target. Walk to the target or
    // exhaust the real menu, without including pagination in key timings.
    const bool rank = string(argv[3])=="rank";
    string target;
    if(rank) {
      auto tab=line.find('\t');
      if(tab==string::npos || tab+1>=line.size())return 4;
      target=line.substr(tab+1);
      line.resize(tab);
    }
    a->clear_composition(sid);
    auto start=steady_clock::now();
    for(char c:line){
      auto st=steady_clock::now();auto cpu=clock();a->process_key(sid,c,0);auto cpu1=clock();
      RIME_STRUCT(RimeContext,k);a->get_context(sid,&k);
      const bool trace = string(argv[3])=="bench-prefix";
      string prefix;
      if (trace) for(int n=0;n<k.menu.num_candidates;n++) {
        if(n) prefix+="|";
        prefix+=k.menu.candidates[n].text;
      }
      a->free_context(&k);
      if(string(argv[3])=="bench" || trace)cout<<"KEY "<<duration<double,milli>(steady_clock::now()-st).count()<<" "<<(cpu1-cpu)*1000.0/CLOCKS_PER_SEC<<" "<<(clock()-cpu1)*1000.0/CLOCKS_PER_SEC<<'\n';
      if(trace)cout<<"PREFIX "<<prefix<<'\n';
    }
    double ms=duration<double,milli>(steady_clock::now()-start).count();
    RIME_STRUCT(RimeContext,ctx);a->get_context(sid,&ctx);
    cout<<line<<"\t"<<ms<<"\t"<<(ctx.composition.preedit?ctx.composition.preedit:"")<<"\t";
    RimeCandidateListIterator it={};a->candidate_list_begin(sid,&it);
    int position=0, hit=0;
    while((position<10 || (rank && !hit)) && a->candidate_list_next(&it)) {
      ++position;
      if(position<=10){if(position>1)cout<<"|";cout<<it.candidate.text;}
      if(rank && !hit && target==it.candidate.text)hit=position;
    }
    if(rank)cout<<"\t"<<hit<<"\t"<<position;
    a->candidate_list_end(&it);
    a->free_context(&ctx);
    a->process_key(sid,32,0);RIME_STRUCT(RimeCommit,commit);
    if(a->get_commit(sid,&commit)){cout<<"\t"<<commit.text;a->free_commit(&commit);}cout<<"\n"<<flush;
  }
  a->destroy_session(sid);a->finalize();
}
