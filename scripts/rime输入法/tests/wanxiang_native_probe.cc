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
#include <vector>
#include <utility>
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
  if (string(argv[3])=="english-learning" || string(argv[3])=="english-learning-verify") {
    const bool verify = string(argv[3])=="english-learning-verify";
    const auto configure = [&]() {
      if (!sid || !a->select_schema(sid,"wanxiang_lite")) return false;
      a->set_option(sid,"ascii_mode",False);
      a->set_option(sid,"english",True);
      a->set_option(sid,"user_predict_off",True);
      char identity[256]={};
      if (!a->get_property(sid,"rime_english_translator",identity,sizeof(identity))) return false;
      return string(identity).find("*english_translator")!=string::npos;
    };
    const auto rank = [&](const string& raw,const string& target) {
      a->clear_composition(sid);
      for (unsigned char ch:raw) if (!a->process_key(sid,ch,0)) return 0;
      RimeCandidateListIterator it={};
      if (!a->candidate_list_begin(sid,&it)) return 0;
      int position=0,found=0;
      while(position<200 && a->candidate_list_next(&it)) {
        ++position;
        if (it.candidate.text && target==it.candidate.text) {found=position;break;}
      }
      a->candidate_list_end(&it);
      return found;
    };
    if (!configure()) return 13;
    for (const auto& row : vector<pair<string,string>>{
        {"mcp","MCP"},{"gpt","GPT"},{"python","python"},{"github","GitHub"},{"iphone","iPhone"}}) {
      int before=rank(row.first,row.second);
      if (!before) return 14;
      if (!verify) {
        if (!a->select_candidate(sid,before-1)) return 15;
        RIME_STRUCT(RimeCommit,commit);
        if (!a->get_commit(sid,&commit)) return 16;
        string text=commit.text;a->free_commit(&commit);
        if (text!=row.second) return 17;
        // Reopen a real native session. Preserve the SAME learned database.
        a->destroy_session(sid);
        sid=a->create_session();
        if (!configure()) return 18;
      }
      int after=rank(row.first,row.second);
      if (after!=1) return 19;
      cout<<"ENGLISH_NATIVE_PASS "<<row.first<<" "<<row.second<<" "<<before<<" -> "<<after<<"\n";
    }
    for (const auto& row : vector<pair<string,string>>{
        {"Mcp","MCP"},{"MCP","MCP"},{"Gpt","GPT"},{"GPT","GPT"},
        {"nihao","你好"},{"jintianwunalichifan","今天去哪里吃饭"}}) {
      if (rank(row.first,row.second)!=1) return 20;
      cout<<"ENGLISH_CONTROL_PASS "<<row.first<<" "<<row.second<<"\n";
    }
    a->destroy_session(sid);a->finalize();return 0;
  }
  if (string(argv[3])=="utilities") {
    const auto raw = [&](RimeSessionId session) {
      const char* value = a->get_input(session);
      return string(value ? value : "");
    };
    const auto type = [&](RimeSessionId session, const string& input) {
      for (unsigned char ch : input) {
        if (!a->process_key(session,ch,0)) return false;
        RIME_STRUCT(RimeCommit,k);
        if (a->get_commit(session,&k)) { a->free_commit(&k); return false; }
      }
      return true;
    };
    const auto commit = [&](RimeSessionId session) {
      RIME_STRUCT(RimeCommit,k); string result;
      if (a->get_commit(session,&k)) { result=k.text; a->free_commit(&k); }
      return result;
    };
    const auto find = [&](RimeSessionId session,const string& wanted) {
      int index=0; RimeCandidateListIterator it={};
      if (!a->candidate_list_begin(session,&it)) return -1;
      while(a->candidate_list_next(&it)) {
        if (it.candidate.text && wanted==it.candidate.text) { a->candidate_list_end(&it); return index; }
        if (++index==100) break;
      }
      a->candidate_list_end(&it);
      return -1;
    };
    if (!type(sid,"nihao")) return 5;
    const string parked=raw(sid);
    int count=0;
    for (const auto& pair : vector<pair<string,string>>{
      {"`riyue","明"},{"`hspn","木"},{"V1+2","3"},{"V1-2","-1"},{"V3*4","12"},
      {"V6/2","3"},{"V(2+3)*4","20"},{"V1.5+2","3.5"},{"Vg","1000000000"},
      {"Vpi","3.14159265359"},{"V2==2","true"},{"Vbase255,16","FF"},{"R123.45","壹佰贰拾叁元肆角伍分"},
      {"N20270102","2027-01-02"},{"U4E2D","中"}}) {
      for (int action=0; action<2; ++action) {
        RimeSessionId tool=a->create_session();
        if (!tool || tool==sid || !a->select_schema(tool,"wanxiang_lite")) return 6;
        a->set_option(tool,"ascii_mode",False);
        if (!type(tool,pair.first)) return 7;
        int index=find(tool,pair.second);
        if(index<0) { cerr<<"UTILITY_CANDIDATE_MISSING "<<pair.first<<" "<<pair.second<<endl; return 8; }
        // Test explicit candidate selection and cancellation separately while
        // the ordinary native session remains open throughout.
        if (action==0 && (!a->select_candidate(tool,index) || commit(tool)!=pair.second)) return 9;
        if (action==1) { a->clear_composition(tool); if (!commit(tool).empty()) return 10; }
        a->destroy_session(tool);
        if (raw(sid)!=parked || !commit(sid).empty()) return 11;
        ++count;
        cout<<"UTILITY_NATIVE_PASS "<<pair.first<<" "<<(action==0?"select":"cancel")<<" "<<pair.second<<"\n";
      }
    }
    if(!a->process_key(sid,32,0)||commit(sid)!="你好") return 12;
    cout<<"UTILITY_SEPARATE_SESSIONS_PASS "<<count<<" parked="<<parked<<" result=你好\n";
    a->destroy_session(sid);a->finalize();return 0;
  }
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
