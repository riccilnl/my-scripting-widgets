#include <rime_api.h>
#include <dlfcn.h>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include <map>
using namespace std;
string hex(const char* x) {if(!x)return "";static const char* d="0123456789abcdef";string s;for(const unsigned char* p=(const unsigned char*)x;*p;p++){s+=d[*p>>4];s+=d[*p&15];}return s;}
int main(int argc,char**argv){if(argc<3)return 1;
if(!dlopen(getenv("RIME_LUA_PLUGIN"),RTLD_NOW|RTLD_GLOBAL)||!dlopen(getenv("RIME_OCTAGRAM_PLUGIN"),RTLD_NOW|RTLD_GLOBAL)){cerr<<dlerror()<<endl;return 2;}
auto a=rime_get_api();RIME_STRUCT(RimeTraits,t); const char* mods[]={"default","deployer","lua","octagram",nullptr};
t.shared_data_dir=argv[1];t.user_data_dir=argv[2];t.app_name="rime.live132";t.distribution_name="live";t.distribution_code_name="live";t.distribution_version="1";t.modules=mods;t.min_log_level=1;a->setup(&t);a->initialize(&t);
if(argc>3&&string(argv[3])=="deploy"){if(a->start_maintenance(true))a->join_maintenance_thread();a->finalize();return 0;}
auto sid=a->create_session();if(!sid||!a->select_schema(sid,"wanxiang_lite"))return 3;a->set_option(sid,"ascii_mode",False);a->set_option(sid,"english",True);
map<int,RimeSessionId> sessions{{0,sid}};int next=1;
string cmd;cout<<"READY"<<endl;while(getline(cin,cmd)){bool consumed=true;if(cmd=="quit")break;
if(cmd=="maintain"){for(auto item:sessions)a->destroy_session(item.second);sessions.clear();bool started=a->start_maintenance(true);if(started)a->join_maintenance_thread();cout<<"DEPLOY:"<<(started?1:0)<<endl;continue;}
if(cmd=="new"){auto id=a->create_session();if(!id||!a->select_schema(id,"wanxiang_lite"))return 8;sessions[next]=id;a->set_option(id,"ascii_mode",False);cout<<next++<<endl;continue;}
auto sep=cmd.find('|');if(sep!=string::npos){sid=sessions.at(stoi(cmd.substr(0,sep)));cmd=cmd.substr(sep+1);}else sid=sessions[0];
if(cmd=="close"){a->destroy_session(sid);for(auto it=sessions.begin();it!=sessions.end();++it)if(it->second==sid){sessions.erase(it);break;}cout<<"closed"<<endl;continue;}
if(cmd.rfind("get:",0)==0){cout<<(a->get_option(sid,cmd.substr(4).c_str())?1:0)<<endl;continue;}
if(cmd.rfind("set:",0)==0){size_t split=cmd.rfind('=');a->set_option(sid,cmd.substr(4,split-4).c_str(),cmd.substr(split+1)=="1");cout<<"ok"<<endl;continue;}
if(cmd.rfind("prop:",0)==0){char buf[200]={};a->get_property(sid,cmd.substr(5).c_str(),buf,sizeof(buf));cout<<buf<<endl;continue;}
if(cmd=="clear")a->clear_composition(sid);else if(cmd.rfind("key:",0)==0)consumed=a->process_key(sid,stoi(cmd.substr(4)),0);else if(cmd.rfind("pick:",0)==0)consumed=a->select_candidate(sid,stoi(cmd.substr(5)));else if(cmd=="force")consumed=a->commit_composition(sid);else if(cmd=="list"){RimeCandidateListIterator it={};if(a->candidate_list_begin(sid,&it)){int i=0;while(a->candidate_list_next(&it)&&i++<150){if(i>1)cout<<",";cout<<hex(it.candidate.text)<<":"<<hex(it.candidate.comment);}a->candidate_list_end(&it);}cout<<endl;continue;}
RIME_STRUCT(RimeCommit,k);string commit;if(a->get_commit(sid,&k)){commit=hex(k.text);a->free_commit(&k);}RIME_STRUCT(RimeContext,c);bool has=a->get_context(sid,&c);cout<<(consumed?1:0)<<"|"<<commit<<"|"<<hex(c.composition.preedit)<<"|"<<c.composition.cursor_pos<<"|"<<c.menu.page_no<<"|"<<c.menu.page_size<<"|"<<c.menu.highlighted_candidate_index<<"|"<<c.menu.is_last_page<<"|";for(int i=0;i<c.menu.num_candidates;i++){if(i)cout<<",";cout<<hex(c.menu.candidates[i].text)<<":"<<hex(c.menu.candidates[i].comment);}cout<<"|"<<hex(c.commit_text_preview)<<"|"<<hex(a->get_input(sid))<<endl;if(has)a->free_context(&c);}
for(auto item:sessions)a->destroy_session(item.second);a->finalize();}
