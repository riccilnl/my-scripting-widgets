#include <rime_api.h>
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
  auto a=rime_get_api();RIME_STRUCT(RimeTraits,t);
  const char* mods[]={"default","deployer","lua",nullptr};
  t.shared_data_dir=argv[1];t.user_data_dir=argv[2];t.app_name="rime.isolated_probe";t.distribution_name="probe";t.distribution_code_name="probe";t.distribution_version="1";t.modules=mods;t.min_log_level=2;
  a->setup(&t);a->initialize(&t);
  if(string(argv[3])=="deploy"){if(a->start_maintenance(true))a->join_maintenance_thread();a->finalize();return 0;}
  RimeSessionId sid=a->create_session();if(!sid||!a->select_schema(sid,"wanxiang_lite")){cerr<<"schema not ready\n";return 2;}
  a->set_option(sid,"ascii_mode",False);
  string line;
  while(getline(cin,line)){
    if(line.empty())continue;
    a->clear_composition(sid);
    auto start=steady_clock::now();
    for(char c:line){
      auto st=steady_clock::now();auto cpu=clock();a->process_key(sid,c,0);auto cpu1=clock();
      RIME_STRUCT(RimeContext,k);a->get_context(sid,&k);a->free_context(&k);
      if(string(argv[3])=="bench")cout<<"KEY "<<duration<double,milli>(steady_clock::now()-st).count()<<" "<<(cpu1-cpu)*1000.0/CLOCKS_PER_SEC<<" "<<(clock()-cpu1)*1000.0/CLOCKS_PER_SEC<<'\n';
    }
    double ms=duration<double,milli>(steady_clock::now()-start).count();
    RIME_STRUCT(RimeContext,ctx);a->get_context(sid,&ctx);
    cout<<line<<"\t"<<ms<<"\t"<<(ctx.composition.preedit?ctx.composition.preedit:"")<<"\t";
    RimeCandidateListIterator it={};a->candidate_list_begin(sid,&it);
    for(int i=0;i<10&&a->candidate_list_next(&it);i++){if(i)cout<<"|";cout<<it.candidate.text;}
    a->candidate_list_end(&it);
    a->free_context(&ctx);
    a->process_key(sid,32,0);RIME_STRUCT(RimeCommit,commit);
    if(a->get_commit(sid,&commit)){cout<<"\t"<<commit.text;a->free_commit(&commit);}cout<<"\n"<<flush;
  }
  a->destroy_session(sid);a->finalize();
}
