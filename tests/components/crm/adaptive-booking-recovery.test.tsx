// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({save:vi.fn(),list:vi.fn(),create:vi.fn(),saved:vi.fn(),reschedule:vi.fn(),openModal:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("next/navigation",()=>({useRouter:()=>({push:vi.fn(),refresh:vi.fn()})}));
vi.mock("sonner",()=>({toast:{success:vi.fn(),error:vi.fn(),warning:vi.fn()}}));
vi.mock("@/lib/actions/pending-booking-requests",()=>({savePendingBookingRequestAction:mocks.save,listPendingBookingRequestsAction:mocks.list}));
vi.mock("@/components/features/bookings/booking-modal/booking-modal-provider",()=>({useAdministrativeBookingModal:()=>({branchId:"22222222-2222-4222-8222-222222222222",openBookingModal:mocks.openModal})}));
vi.mock("@/lib/actions/inhouse-booking",()=>({createInhouseBookingMultiAction:mocks.create}));
vi.mock("@/app/(dashboard)/crm/bookings/actions",()=>({rescheduleBookingAction:mocks.reschedule}));
vi.mock("@/lib/actions/administrative-booking",()=>({getAdministrativeBookingCustomerPrefillAction:vi.fn(async()=>({ok:false}))}));
vi.mock("@/lib/actions/assignment-recommendations",()=>({getProspectiveDriverRecommendationsAction:vi.fn(async()=>[])}));
vi.mock("@/lib/actions/attendance-queue",()=>({getAttendanceQueueSuggestionAction:vi.fn(async()=>null)}));
vi.mock("@/lib/actions/driver-actions",()=>({assignBookingDriverAction:vi.fn()}));
import { useBookingModalState } from "@/components/features/bookings/booking-modal/use-booking-modal-state";
import { PendingBookingRequests } from "@/components/features/bookings/pending-booking-requests";
import { WORKSPACE_DOMAIN_EVENT } from "@/components/features/dashboard/workspace-domain-events";
import type { CrmBookingWorkspaceProps } from "@/components/features/bookings/booking-modal/booking-modal-types";
const service="11111111-1111-4111-8111-111111111111",branch="22222222-2222-4222-8222-222222222222";
const props:CrmBookingWorkspaceProps={branchId:branch,branchName:"LOCAL Synthetic Branch",initialMode:"phone",initialName:"Synthetic Customer",
  initialPhone:"09171234567",initialServiceId:service,initialDate:"2027-01-10",initialTime:"10:07",onRequestSaved:mocks.saved,
  bookingRules:{inSpaStartTime:"09:00",inSpaEndTime:"21:00",homeServiceEnabled:true,homeServiceStartTime:"09:00",homeServiceEndTime:"21:00",maxAdvanceBookingDays:365},
  services:[{id:service,name:"Synthetic Service",price:500,durationMinutes:60,availableInSpa:true,availableHomeService:true}],staff:[],resources:[]};
beforeEach(()=>{
  vi.clearAllMocks();
  mocks.save.mockImplementation(async(input)=>({ok:true,id:input.requestId,revision:Math.max(1,input.expectedRevision),updatedAt:"2026-12-14T00:00:00Z"}));
  vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({available:false,message:"No qualified provider",providers:[],options:[]})})));
});
afterEach(()=>vi.unstubAllGlobals());
describe("CRM durable intake and recovery",()=>{
  it("receives a client without waiting for availability or requiring a therapist",async()=>{
    const {result,unmount}=renderHook(()=>useBookingModalState(props));
    expect(result.current.intakeFirst).toBe(true);
    await act(async()=>{await Promise.all([result.current.savePendingRequest(),result.current.savePendingRequest()]);});
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.saved).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![0].input).toMatchObject({
      fullName:"Synthetic Customer",startTime:"10:07:00",serviceIds:[service],
    });
    unmount();
  });
  it("does not silently drop an explicit payment selection on intake",async()=>{
    const {result,unmount}=renderHook(()=>useBookingModalState(props));
    act(()=>{result.current.setPaymentReceived(true);});
    await act(async()=>{await result.current.savePendingRequest();});
    expect(mocks.save).not.toHaveBeenCalled();
    expect(result.current.pendingSaveMessage).toContain("does not record payments");
    unmount();
  });
  it("preserves cancelled-booking provenance when receiving a replacement request",async()=>{
    const cancelledId="12121212-1212-4121-8121-121212121212";
    const {result,unmount}=renderHook(()=>useBookingModalState({...props,rebookedFromBookingId:cancelledId,rebookedGuestName:"Anna Guest"}));
    await act(async()=>{await result.current.savePendingRequest();});
    expect(mocks.save.mock.calls[0]![0].input).toMatchObject({
      rebookedFromBookingId:cancelledId,rebookedRecipientName:"Anna Guest",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    unmount();
  });
  it("saves intake before resource allocation and rejects repeated simultaneous submit clicks",async()=>{
    const {result,unmount}=renderHook(()=>useBookingModalState(props));
    await act(async()=>{await Promise.all([result.current.submit(),result.current.submit()]);});
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0]![0].input).toMatchObject({fullName:"Synthetic Customer",startTime:"10:07:00",serviceIds:[service]});
    expect(mocks.create).not.toHaveBeenCalled();
    expect(result.current.pendingSaveMessage).toContain("Request saved");
    unmount();
  });
  it("retains the request UUID and expected revision after an interrupted save",async()=>{
    mocks.save.mockRejectedValueOnce(new Error("Synthetic connection interruption"));
    const {result,unmount}=renderHook(()=>useBookingModalState(props));
    await act(async()=>{await result.current.savePendingRequest();});
    await act(async()=>{await result.current.savePendingRequest();});
    expect(mocks.save.mock.calls[0]![0].requestId).toBe(mocks.save.mock.calls[1]![0].requestId);
    expect(mocks.save.mock.calls[1]![0].expectedRevision).toBe(0);
    expect(mocks.saved).toHaveBeenCalledTimes(1);
    unmount();
  });
  it("resumes guests, exact times and manual choices without reconstructing a confirmed booking",async()=>{
    const pending={id:"33333333-3333-4333-8333-333333333333",branchId:branch,revision:4,status:"pending" as const,dependencies:["arrangement" as const],updatedAt:"2026-12-14T00:00:00Z",confirmedOrderId:null,
      input:{branchId:branch,fullName:"Saved Customer",phone:"09171234567",serviceIds:[service],date:"2027-01-10",startTime:"10:07:00",type:"walkin" as const,crmBookingMode:"phone" as const,bookingFor:"me_and_others" as const,
        attendees:[{id:"44444444-4444-4444-8444-444444444444",name:"Saved Customer",isOrganizer:true,serviceIds:[service]},
          {id:"55555555-5555-4555-8555-555555555555",name:"Saved Guest",isOrganizer:false,serviceIds:[service],startTime:"11:07:00",staffId:"66666666-6666-4666-8666-666666666666"}]}};
    const {result,unmount}=renderHook(()=>useBookingModalState({...props,pendingRequest:pending}));
    expect(result.current.attendeeDrafts.map((guest)=>guest.name)).toEqual(["Saved Customer","Saved Guest"]);
    await act(async()=>{await result.current.savePendingRequest();});
    expect(mocks.save.mock.calls[0]![0]).toMatchObject({requestId:pending.id,expectedRevision:4,input:{attendees:[
      {id:pending.input.attendees[0]!.id},{id:pending.input.attendees[1]!.id,startTime:"11:07:00",staffId:pending.input.attendees[1]!.staffId}]}});
    expect(mocks.create).not.toHaveBeenCalled();
    unmount();
  });
  it("resumes a partially confirmed request on the first unconfirmed guest and protects booked guests",async()=>{
    const service2="77777777-7777-4777-8777-777777777777";
    const guestOneId="44444444-4444-4444-8444-444444444444";
    const guestTwoId="55555555-5555-4555-8555-555555555555";
    const partialPending={id:"33333333-3333-4333-8333-333333333333",branchId:branch,revision:5,status:"pending" as const,dependencies:["arrangement" as const],updatedAt:"2026-12-14T00:00:00Z",confirmedOrderId:null,
      confirmedAttendeeIds:[guestOneId],
      input:{branchId:branch,fullName:"Saved Customer",phone:"09171234567",serviceIds:[service,service2],date:"2027-01-10",startTime:"10:07:00",type:"walkin" as const,crmBookingMode:"phone" as const,bookingFor:"me_and_others" as const,
        attendees:[{id:guestOneId,name:"Saved Customer",isOrganizer:true,serviceIds:[service]},
          {id:guestTwoId,name:"Remaining Guest",isOrganizer:false,serviceIds:[service2],startTime:"11:07:00"}]}};
    const partialProps={...props,pendingRequest:partialPending,services:[...props.services,{id:service2,name:"Remaining Service",price:750,durationMinutes:90,availableInSpa:true,availableHomeService:true}]};
    const {result,unmount}=renderHook(()=>useBookingModalState(partialProps));
    expect(result.current.activeGuestId).toBe(guestTwoId);
    expect(result.current.confirmationGuests.map((guest)=>guest.id)).toEqual([guestTwoId]);
    expect(result.current.groupTotalPrice).toBe(750);
    act(()=>{result.current.removeGuest(guestOneId);result.current.clearBookingGuests();});
    expect(result.current.attendeeDrafts.map((guest)=>guest.id)).toEqual([guestOneId,guestTwoId]);
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({available:true,providers:[],options:[]})})));
    mocks.save.mockResolvedValueOnce({ok:true,id:partialPending.id,revision:6,updatedAt:"2026-12-14T00:01:00Z"});
    mocks.create.mockResolvedValueOnce({ok:true,bookingId:"88888888-8888-4888-8888-888888888888",orderId:"99999999-9999-4999-8999-999999999999",requestRevision:7,remainingAttendeeIds:[]});
    await act(async()=>{await result.current.submit();});
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      pendingRequestId:partialPending.id,
      pendingRequestRevision:6,
      confirmAttendeeIds:[guestTwoId],
    }));
    expect(result.current.confirmedAttendeeIds).toEqual([guestOneId,guestTwoId]);
    unmount();
  });
  it("forwards cancelled booking provenance and guest identity on rebook without inheriting old payment",async()=>{
    const cancelledId="12121212-1212-4121-8121-121212121212";
    vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({available:true,providers:[],options:[]})})));
    mocks.create.mockResolvedValueOnce({ok:true,bookingId:"88888888-8888-4888-8888-888888888888",orderId:"99999999-9999-4999-8999-999999999999"});
    const {result,unmount}=renderHook(()=>useBookingModalState({
      ...props,
      rebookedFromBookingId:cancelledId,
      rebookedGuestName:"Anna Guest",
    }));
    expect(result.current.paymentReceived).toBe(false);
    await act(async()=>{await result.current.submit();});
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      rebookedFromBookingId:cancelledId,
      rebookedRecipientName:"Anna Guest",
      paymentReceived:false,
    }));
    unmount();
  });
  it("refreshes the visible intake from a same-branch live event and ignores another branch",async()=>{
    const item={id:"req-live",branchId:branch,revision:1,status:"pending" as const,dependencies:["arrangement" as const],updatedAt:"2026-12-14T00:00:00Z",confirmedOrderId:null,
      input:{branchId:branch,fullName:"New Live Customer",phone:"09171234567",serviceIds:[service],date:"2027-01-10",startTime:"10:07:00",type:"walkin" as const,crmBookingMode:"phone" as const}};
    mocks.list.mockResolvedValueOnce({ok:true,requests:[],totalCount:0,hasMore:false});
    mocks.list.mockResolvedValueOnce({ok:true,requests:[item],totalCount:1,hasMore:false});
    const view=render(<PendingBookingRequests />);
    await waitFor(()=>expect(screen.getByText("No clients awaiting arrangements.")).toBeTruthy());
    act(()=>window.dispatchEvent(new CustomEvent(WORKSPACE_DOMAIN_EVENT,{detail:{name:"booking.request_changed",branchId:"other",payload:{}}})));
    expect(mocks.list).toHaveBeenCalledTimes(1);
    act(()=>{for(let i=0;i<5;i++) window.dispatchEvent(new CustomEvent(WORKSPACE_DOMAIN_EVENT,{detail:{name:"booking.request_changed",branchId:branch,payload:{}}}));});
    await waitFor(()=>expect(screen.getByText(/New Live Customer/)).toBeTruthy());
    expect(mocks.list).toHaveBeenCalledTimes(2);
    view.unmount();
  });
  it("paginates older pending customer requests cleanly without truncating beyond page size",async()=>{
    const makeItem=(id:string,fullName:string)=>({
      id,branchId:branch,revision:1,status:"pending" as const,dependencies:["arrangement" as const],updatedAt:"2026-12-14T00:00:00Z",confirmedOrderId:null,
      input:{branchId:branch,fullName,phone:"09171234567",serviceIds:[service],date:"2027-01-10",startTime:"10:07:00",type:"walkin" as const,crmBookingMode:"phone" as const},
    });
    mocks.list.mockResolvedValueOnce({ok:true,requests:[makeItem("req-1","First Pending")],totalCount:2,hasMore:true});
    mocks.list.mockResolvedValueOnce({ok:true,requests:[makeItem("req-2","Older Pending")],totalCount:2,hasMore:false});
    render(<PendingBookingRequests />);
    await waitFor(()=>{expect(screen.getByText(/First Pending/)).toBeTruthy();});
    expect(screen.getByText(/\(1 of 2\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Load older requests"}));
    await waitFor(()=>{expect(screen.getByText(/Older Pending/)).toBeTruthy();});
    expect(mocks.list).toHaveBeenLastCalledWith({limit:50,offset:1});
  });
});
